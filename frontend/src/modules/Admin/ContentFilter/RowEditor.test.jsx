import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

const calls = [];
let fail = null;
let hold = null; // a promise the next PUT waits on: a save still in flight
vi.mock('../../../lib/api.mjs', () => ({
  DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); if (hold) await hold; if (fail) { const e = new Error(fail); fail = null; throw e; } return {}; },
}));
if (!window.PointerEvent) window.PointerEvent = class PointerEvent extends MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; } };
const { RowEditor } = await import('./RowEditor.jsx');
const { SignOffPanel } = await import('./SignOffPanel.jsx');

const word = { id: 'cue:w1', peekId: 'w1', members: ['w1'], kind: 'words', group: 'profanity', label: 'damn', modality: 'said', in: 70.2, out: 70.6, effect: 'mute', card: null, handFixed: false, unsure: [], reviewed: null };
const shown = { id: 'cue:v1', peekId: 'v1', members: ['v1'], kind: 'picture', group: 'sex_any', label: 'Billboard', modality: 'shown', in: 50, out: 58, effect: 'blur', card: null, handFixed: false, unsure: [], reviewed: null };
const show = (row, extra = {}) => { const onChanged = vi.fn(); render(<MantineProvider><RowEditor ratingKey="77" row={row} onChanged={onChanged} {...extra} /></MantineProvider>); return onChanged; };

const skippedWord = { id: 'cue:l1', peekId: 'l1', members: ['l1'], kind: 'scenes', group: 'blasphemy', label: 'L*rd', modality: 'said', in: 2664, out: 2670, effect: 'skip-card', card: null, handFixed: false, unsure: ['exchange-by-length'], timing: 'rough', reviewed: null };
beforeEach(() => { calls.length = 0; fail = null; hold = null; });
const btn = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
// The effects live in a menu on the effect button (Fable design 2026-11-22).
// Refine and Redo live in the decision bar's More menu.
const openMore = async () => { fireEvent.click(screen.getByRole('button', { name: /^More for this part/ })); return screen.findByRole('menu'); };
const openEffects = async () => { fireEvent.click(screen.getByRole('button', { name: /^Effect:/ })); return screen.findByRole('menu'); };
// An effect item reads "Mute M"; the word rulings below it read "Mute this word", so match the key too.
const item = (name) => screen.getByRole('menuitem', { name: new RegExp(`^${name}( [A-Z])?$`) });

describe('RowEditor (the part card)', () => {
  beforeEach(() => { calls.length = 0; fail = null; vi.restoreAllMocks(); });
  it('lays its parts out on the page grid: a head panel beside the picture, then caption, strip, fix, decide, status', () => {
    const { container } = render(<MantineProvider><RowEditor ratingKey="77" row={word} onChanged={vi.fn()} status={<span>bar</span>} /></MantineProvider>);
    const card = container.querySelector('.cf-card-part');
    expect(card.getAttribute('aria-label')).toBe('Part under review');
    expect(card.classList.contains('cf-card-part--spread')).toBe(true);
    const head = card.querySelector(':scope > .cf-card-part__head');
    expect(head.querySelector('.cf-card-part__identity')).toBeTruthy();
    expect(head.querySelector('.cf-card-part__why')).toBeTruthy();
    // Direct children, in grid order: the head, the empty caption, the strip, the fix row, the decision bar, the status line.
    expect([...card.children].map((n) => n.className.split(' ')[0])).toEqual(['cf-card-part__head', 'cf-strip-caption', 'cf-card-part__timing', 'cf-fix', 'cf-card-part__actions', 'cf-card-part__status']);
    // The caption's left says what I / O will do (Task 10), but not before there is a playhead; with
    // nothing saving there is no status either.
    expect(card.querySelector('.cf-strip-caption').textContent).toBe('');
    expect(card.querySelector('.cf-strip-caption [role="status"]')).toBeNull();
  });
  it('shows the subtitle lines of a row with evidence', () => {
    show({ ...word, unsure: ['subtitles-innocent'], timing: 'rough', evidence: [{ at: 70.1, text: 'Oh damn, the bus.' }, { at: 3725.5, text: 'Damn it all.' }] });
    const list = screen.getByRole('list', { name: 'From the subtitles' });
    const lines = [...list.querySelectorAll('li')].map((li) => li.textContent);
    expect(lines).toEqual(['1:10Oh damn, the bus.', '1:02:05Damn it all.']);
    // One line each (ellipsis when narrow): the full line is the tooltip, so every timestamp shows.
    expect([...list.querySelectorAll('li')].map((li) => li.getAttribute('title'))).toEqual(['1:10 Oh damn, the bus.', '1:02:05 Damn it all.']);
    expect(list.querySelector('li .cf-card-part__evidence-text')).toBeTruthy();
    expect(screen.getByText('From the subtitles')).toBeTruthy();
    // No new control: the list is text only.
    expect(list.querySelector('button, a, input')).toBeNull();
  });
  it('a row with no evidence has no subtitle list', () => {
    show(word);
    expect(screen.queryByRole('list', { name: 'From the subtitles' })).toBeNull();
  });
  it('the part state is said once: one state chip, no timing chip, no "Refined" pill', () => {
    const { container } = render(<MantineProvider><RowEditor ratingKey="77" row={{ ...word, timing: 'refined', unsure: [] }} onChanged={vi.fn()} /></MantineProvider>);
    const states = container.querySelectorAll('.cf-state');
    expect(states).toHaveLength(1);
    expect(states[0].textContent).toBe('Not reviewed');
    expect(container.querySelector('.cf-card-part__chip')).toBeNull();
    expect(screen.queryByText('Refined')).toBeNull();
  });
  it('a word refine did not find is never a green "Safe window": amber, in words, with Refine again in More', async () => {
    show({ ...word, timing: 'safe-window', unsure: ['refine-giveup', 'safe-window'] });
    expect(screen.queryByText('Safe window')).toBeNull();
    const chip = screen.getByText('Not reviewed · Word not found').closest('.cf-state');
    expect(chip.getAttribute('data-state')).toBe('open');
    expect(chip.className).toContain('is-warn');
    expect(screen.getByText(/Refine could not find this word/)).toBeTruthy();
    await openMore();
    expect(screen.getByRole('menuitem', { name: /^Refine again/ })).toBeTruthy();
  });
  it('a rough part refine already tried offers "Refine again" in More, not Refine', async () => {
    show({ ...shown, timing: 'rough', unsure: ['refine-coarse-edges'] });
    expect(screen.getByText(/Refine couldn't pin this; drag the handles to fit it by eye/)).toBeTruthy();
    await openMore();
    expect(screen.getByRole('menuitem', { name: /^Refine again/ })).toBeTruthy();
  });
  it('a rough part not refined yet offers Refine, in More', async () => {
    show({ ...shown, timing: 'rough', unsure: [] });
    await openMore();
    expect(screen.getByRole('menuitem', { name: /^Refine( R)?$/ })).toBeTruthy();
  });
  it('the timing row carries no timecode readout (it changed width and shook the strip)', () => {
    show(word, { position: { index: 0, total: 3 } });
    expect(screen.queryByText(/1:10\.20–1:10\.60/)).toBeNull();
    expect(screen.getByLabelText('Part 1 of 3').textContent).toBe('1 of 3');
  });
  it('on the Refine tab the card has no verdict buttons', () => {
    show(word, { stage: 'refine' });
    expect(screen.queryByRole('button', { name: /^Keep it filtered/ })).toBeNull();
    expect(screen.getByText(/Verdicts are given on the Review tab/)).toBeTruthy();
  });
  it('a shown row offers no Mute or Bleep in its effect menu', async () => {
    show(shown);
    await openEffects();
    expect(screen.queryByRole('menuitem', { name: /^Mute/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /^Bleep/ })).toBeNull();
    expect(item('Blur')).toBeTruthy();
  });
  it('says where the part sits; Previous and Next step through the handlers', () => {
    const handlers = { prev: vi.fn(), next: vi.fn() };
    show(word, { position: { index: 4, total: 17 }, handlers });
    expect(screen.getByLabelText('Part 5 of 17').textContent).toBe('5 of 17');
    fireEvent.click(btn('Next'));
    fireEvent.click(btn('Previous'));
    expect(handlers.next).toHaveBeenCalled(); expect(handlers.prev).toHaveBeenCalled();
  });
  it('every button carries its key; verdicts and effects go through the station', async () => {
    const handlers = { verdict: vi.fn(), effect: vi.fn(), refine: vi.fn(), togglePlay: vi.fn(), replay: vi.fn(), playWithout: vi.fn() };
    show(word, { handlers });
    fireEvent.click(btn('Keep it filtered')); fireEvent.click(btn('Let it play'));
    expect(handlers.verdict.mock.calls.map((c) => c[0])).toEqual(['approve', 'remove']);
    const kbds = [...document.querySelectorAll('.cf-card-part button kbd')].map((n) => n.textContent);
    expect(kbds).toEqual(expect.arrayContaining(['E', 'F', 'L']));
    await openEffects();
    const menuKeys = [...document.querySelectorAll('[role="menu"] kbd')].map((n) => n.textContent);
    expect(menuKeys).toEqual(expect.arrayContaining(['M', 'P', 'K']));
    fireEvent.click(item('Bleep'));
    expect(handlers.effect).toHaveBeenCalledWith('p');
  });
  it('the effect menu checks the effect the part has now', async () => {
    show(word);
    await openEffects();
    expect(item('Mute').getAttribute('aria-checked')).toBe('true');
    expect(item('Bleep').getAttribute('aria-checked')).toBe('false');
  });
  it('the Blur item says it plays as the whole picture when untracked, however long: a chosen Blur is never hidden (2026-11-30)', async () => {
    const long = { ...shown, tracked: false, in: 3801.6, out: 3840.2 };
    const { unmount } = render(<MantineProvider><RowEditor ratingKey="77" row={long} maxHideSec={20} /></MantineProvider>);
    await openEffects();
    expect(item('Blur · whole picture \\(not tracked\\)')).toBeTruthy();
    unmount(); cleanup();
    render(<MantineProvider><RowEditor ratingKey="77" row={{ ...long, out: 3810 }} maxHideSec={20} /></MantineProvider>);
    await openEffects();
    expect(item('Blur · whole picture \\(not tracked\\)')).toBeTruthy();
    cleanup();
    render(<MantineProvider><RowEditor ratingKey="77" row={{ ...long, tracked: true }} maxHideSec={20} /></MantineProvider>);
    await openEffects();
    expect(item('Blur')).toBeTruthy();
  });
  it('a shown part the household lets play still says what Blur would play on it', async () => {
    show({ ...shown, acts: false, effect: 'off', tracked: false, in: 3801.6, out: 3840.2 }, { maxHideSec: 20 });
    await openEffects();
    expect(item('Blur · whole picture \\(not tracked\\)')).toBeTruthy();
  });
  it('a word skipped for being long on rough timing says why, and Refine is offered in More', async () => {
    const handlers = { refine: vi.fn() };
    show(skippedWord, { handlers });
    expect(screen.getByText(/Rough timing makes this a 6.0 s part, too long to bleep/)).toBeTruthy();
    await openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Refine/ }));
    expect(handlers.refine).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await openEffects();
    expect(item('Mute')).toBeTruthy(); expect(item('Bleep')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /^Hide picture/ })).toBeNull();
  });
  it('a part being refined shows its state instead of the button', () => {
    show(skippedWord, { refineState: { state: 'Refining…' } });
    expect(screen.getByText('Refining…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Refine/ })).toBeNull();
  });
  it('Home on the start handle and End on the end handle take the player time, and the nudge saves itself', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(null);
    const onChanged = show(word);
    expect(screen.queryByRole('button', { name: /^Save timing/ })).toBeNull();
    previewStore.currentTime.mockReturnValue(70.1);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Start' }), { key: 'Home' });
    previewStore.currentTime.mockReturnValue(70.8);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'End' }), { key: 'End' });
    expect(screen.getByRole('slider', { name: 'End' }).getAttribute('aria-valuetext')).toBe('1:10.80');
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0]).toEqual({ path: 'api/v1/content-filter/77/cues/w1', body: { nudge: { in: 70.1, out: 70.8 } }, method: 'PUT' });
    expect(onChanged).toHaveBeenCalled();
  });
  it('a hand fix hides exactly the span on screen: what you mark is what is hidden (owner, 2026-11-30)', async () => {
    // Shown 70.0–70.75 is the mute's pads around the part's own 70.2–70.6; a hand fix is never padded.
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.5);
    show({ ...word, in: 70, out: 70.75, core: [70.2, 70.6] });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'End' }), { key: 'End' });
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0].body).toEqual({ nudge: { in: 70, out: 70.5 } });
  });
  it('Undo on a padded part puts back its own previous edges, not the padded span', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.1);
    const hand = { ...word, in: 70, out: 70.75, core: [70.2, 70.6], handFixed: true };
    const { rerender } = render(<MantineProvider><RowEditor ratingKey="77" row={hand} onChanged={() => {}} /></MantineProvider>);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Start' }), { key: 'Home' });
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0].body).toEqual({ nudge: { in: 70.1, out: 70.75 } });
    rerender(<MantineProvider><RowEditor ratingKey="77" row={{ ...hand, in: 70.1, core: [70.1, 70.75] }} onChanged={() => {}} /></MantineProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Fix it E' }));
    fireEvent.click(await screen.findByRole('button', { name: /Undo timing change/ }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ nudge: { in: 70, out: 70.75 } });
  });
  it('a save in flight greys the strip but the handles stay live, and the latest position is what saves', async () => {
    let release; hold = new Promise((r) => { release = r; });
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.1);
    const { rerender } = render(<MantineProvider><RowEditor ratingKey="77" row={word} onChanged={() => {}} /></MantineProvider>);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Start' }), { key: 'Home' });
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(screen.getByLabelText('Timing').className).toContain('is-saving');
    // still in flight: the end moves anyway
    previewStore.currentTime.mockReturnValue(70.9);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'End' }), { key: 'End' });
    expect(screen.getByRole('slider', { name: 'End' }).getAttribute('aria-valuetext')).toBe('1:10.90');
    hold = null; release();
    await waitFor(() => expect(calls).toHaveLength(2), { timeout: 3000 });
    expect(calls[1].body).toEqual({ nudge: { in: 70.1, out: 70.9 } });
    // the reload of the first save lands: the newer span stays on screen
    rerender(<MantineProvider><RowEditor ratingKey="77" row={{ ...word, in: 70.1, handFixed: true }} onChanged={() => {}} /></MantineProvider>);
    expect(screen.getByRole('slider', { name: 'End' }).getAttribute('aria-valuetext')).toBe('1:10.90');
  });
  it('a part can be marked as short as 0.05 s: no padding floor (2026-11-30: an out point kept being refused at 0.4 s)', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.7);
    show({ ...word, in: 70, out: 70.75, core: [70.2, 70.6] });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Start' }), { key: 'Home' });
    expect(screen.getByRole('slider', { name: 'Start' }).getAttribute('aria-valuenow')).toBe('70.7');
    expect(screen.getByRole('slider', { name: 'Start' }).getAttribute('aria-valuemax')).toBe('70.7');
  });
  it('dragging a neighbour too saves both timings together, with no Save press', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(71.4);
    const near = { ...word, id: 'cue:w2', peekId: 'w2', members: ['w2'], label: 'heck', in: 71.0, out: 71.5 };
    show(word, { neighbours: [word, near] });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'heck: End' }), { key: 'End' });
    fireEvent.keyDown(screen.getByRole('slider', { name: 'End' }), { key: 'ArrowRight' });
    await waitFor(() => expect(calls).toHaveLength(2), { timeout: 3000 });
    expect(calls.map((c) => c.path).sort()).toEqual(['api/v1/content-filter/77/cues/w1', 'api/v1/content-filter/77/cues/w2']);
    expect(calls.find((c) => c.path.endsWith('w2')).body).toEqual({ nudge: { in: 71, out: 71.4 } });
  });
  it('Use household settings puts the part back on the household settings', async () => {
    show(word);
    await openEffects();
    fireEvent.click(item('Use household settings'));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ path: 'api/v1/content-filter/77/cues/w1', body: { effect: 'profile', disabled: false }, method: 'PUT' });
  });
  it('a refused write shows its message and does not reload', async () => {
    fail = 'A filter run is writing this film. Effects and timing can change when it finishes.';
    const onChanged = show(word);
    await openEffects();
    fireEvent.click(item('Use household settings'));
    expect(await screen.findByText(/Effects and timing can change when it finishes/)).toBeTruthy();
    expect(onChanged).not.toHaveBeenCalled();
  });
  it('the word ruling, under More for this word, writes this film\'s word setting', async () => {
    show(word);
    await openEffects();
    fireEvent.click(screen.getByRole('menuitem', { name: 'More for this word…' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Bleep', hidden: true }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ path: 'api/v1/content-filter/77/words/damn', body: { value: 'bleep' }, method: 'PUT' });
  });
  it('effects and timing are disabled while a run holds the film; the verdicts are not', () => {
    show(word, { busyText: 'A run holds this film: effects and timing can change when it finishes.' });
    expect(screen.getByText(/A run holds this film/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Effect:/ }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /^Save timing/ })).toBeNull();
    expect(btn('Keep it filtered').disabled).toBe(false);
  });
  it('a part that plays under the settings reads Plays, offers no Refine, no verdicts and no timing', () => {
    show({ ...word, acts: false, why: 'settings', effect: 'off' });
    expect(screen.getByRole('button', { name: /^Effect: Plays/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Refine/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Keep it filtered/ })).toBeNull();
    expect(screen.queryByRole('slider', { name: 'Start' })).toBeNull();
    expect(screen.getByText(/your settings let this kind of part play/)).toBeTruthy();
  });
});

describe('RowEditor states', () => {
  beforeEach(() => { calls.length = 0; });
  it('the word control shows this film\'s ruling for the word', async () => {
    show(word, { wordRulings: { damn: 'bleep' } });
    await openEffects();
    fireEvent.click(screen.getByRole('menuitem', { name: 'More for this word…' }));
    expect((await screen.findByRole('radio', { name: 'Bleep', hidden: true })).checked).toBe(true);
  });
});

describe('SignOffPanel', () => {
  beforeEach(() => { calls.length = 0; });
  it('lists what is missing; approving is the status card\'s (no button here, no stage dropdown)', () => {
    render(<MantineProvider><SignOffPanel signOff={{ ready: false, missing: ['3 of 9 parts not reviewed'], parent: null }} approval={{}} /></MantineProvider>);
    expect(screen.getByText('3 of 9 parts not reviewed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve for family' })).toBeNull();
    expect(screen.queryByText('Stage again')).toBeNull();
  });
  it('offers Withdraw once approved and delegates it to the approval owner', () => {
    const submit = vi.fn();
    render(<MantineProvider><SignOffPanel signOff={{ ready: false, missing: [], parent: { by: 'p', at: 'x' } }} approval={{ submit }} /></MantineProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw approval' }));
    expect(submit).toHaveBeenCalledWith('withdraw');
  });
});

describe('the effect menu stays short (review 2026-11-22)', () => {
  it('lists the effects, one settings item, and the word rulings behind one item', async () => {
    show(word);
    await openEffects();
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((n) => n.textContent.trim());
    expect(items).toEqual(['MuteM', 'BleepP', 'SkipK', 'Let it play (off)', 'Use household settings', 'More for this word…']);
  });
  it('a letter in the open menu picks that effect and closes it', async () => {
    const handlers = { effect: vi.fn() };
    show(word, { handlers });
    const menu = await openEffects();
    fireEvent.keyDown(menu, { key: 'p' });
    expect(handlers.effect).toHaveBeenCalledWith('p');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

describe('the decision bar on the part card (2026-12-01)', () => {
  it('the card renders one decision bar and no element says Approve', () => {
    show(word, { position: { index: 16, total: 22 } });
    expect(document.querySelectorAll('.cf-card-part .cf-decide')).toHaveLength(1);
    expect(screen.queryByText('Approve')).toBeNull();
    expect(btn('Keep it filtered').className).toContain('is-primary');
    expect(document.querySelectorAll('.cf-card-part .is-primary')).toHaveLength(1);
  });
  it('no button is only an icon: each has text outside its key', () => {
    show({ ...word, handFixed: true }, { canUndo: true, position: { index: 1, total: 3 } });
    fireEvent.click(screen.getByRole('button', { name: 'Fix it E' }));
    for (const b of document.querySelectorAll('.cf-card-part button')) {
      if (b.getAttribute('role') === 'slider' || b.closest('[class*="cf-strip"], .cf-timing-strip')) continue;
      const clone = b.cloneNode(true);
      clone.querySelectorAll('kbd').forEach((k) => k.remove());
      const text = (clone.textContent || '').trim();
      // The fix row's 50 ms steps carry their word in the label, beside the edge's chip.
      if (!text && b.closest('.cf-fix__edge') && /50 ms/.test(b.getAttribute('aria-label') || '')) continue;
      expect(text, `icon-only: ${b.getAttribute('aria-label') || b.outerHTML.slice(0, 100)}`).not.toBe('');
    }
  });
  it('a draft shows Saving… and writes itself after a pause; there is no Save button', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.0);
    const ports = { current: {} };
    show(word, { ports });
    act(() => ports.current.markIn());
    const saving = screen.getByText(/Saving/);
    expect(saving.closest('.cf-strip-caption')).toBeTruthy();
    expect(screen.getAllByText(/Saving/)).toHaveLength(1); // the fix row no longer repeats it
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
    expect(calls).toHaveLength(0);
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0].body).toEqual({ nudge: { in: 70, out: 70.6 } });
  });
  it('waits for the pointer to let go before saving a drag', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.1);
    show(word);
    const start = screen.getByRole('slider', { name: 'Start' });
    fireEvent.keyDown(start, { key: 'Home' });
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls).toHaveLength(1);
  });
  it('a refused autosave shows its message and does not retry the same draft', async () => {
    fail = 'A filter run is writing this film.';
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.1);
    show(word);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Start' }), { key: 'Home' });
    expect(await screen.findByText(/A filter run is writing this film/, {}, { timeout: 3000 })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 900));
    expect(calls).toHaveLength(1);
  });
  it('Undo puts back what the last autosave replaced: the measured timing when there was no hand fix', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.1);
    const { rerender } = render(<MantineProvider><RowEditor ratingKey="77" row={word} onChanged={() => {}} /></MantineProvider>);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Start' }), { key: 'Home' });
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    // the film refreshes the row to the saved timing
    rerender(<MantineProvider><RowEditor ratingKey="77" row={{ ...word, in: 70.1, handFixed: true }} onChanged={() => {}} /></MantineProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Fix it E' }));
    fireEvent.click(await screen.findByRole('button', { name: /Undo timing change/ }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual({ path: 'api/v1/content-filter/77/cues/w1', body: { nudge: null }, method: 'PUT' });
  });
  it('Back to measured timing is shown in the fix row only on a hand-fixed part with no draft', () => {
    const ports = { current: {} };
    show({ ...word, handFixed: true }, { ports });
    act(() => ports.current.fix());
    expect(screen.getByRole('button', { name: /Back to measured timing/ })).toBeTruthy();
    cleanup();
    const ports2 = { current: {} };
    show(word, { ports: ports2 });
    act(() => ports2.current.fix());
    expect(screen.queryByRole('button', { name: /Back to measured timing/ })).toBeNull();
  });
  it('fix() opens the fix row, a second call makes Out the active chip; closeFix() closes it once', () => {
    const ports = { current: {} };
    show(word, { ports });
    expect(document.querySelector('.cf-fix').getAttribute('data-open')).toBe('false');
    act(() => ports.current.fix());
    expect(document.querySelector('.cf-fix').getAttribute('data-open')).toBe('true');
    expect(screen.getByRole('button', { name: /^In \d+:/ }).getAttribute('aria-pressed')).toBe('true');
    act(() => ports.current.fix());
    expect(screen.getByRole('button', { name: /^Out \d+:/ }).getAttribute('aria-pressed')).toBe('true');
    let r; act(() => { r = ports.current.closeFix(); });
    expect(r).toBe(true);
    act(() => { r = ports.current.closeFix(); });
    expect(r).toBe(false);
    expect(document.querySelector('.cf-fix').getAttribute('data-open')).toBe('false');
  });
  it('a part with no strip has dead edge steps disabled and nothing nudges', () => {
    const ports = { current: {} };
    show({ ...word, members: ['w1', 'w2'], id: 'group:g1' }, { ports });
    act(() => ports.current.fix());
    for (const n of ['In 50 ms earlier', 'In 50 ms later', 'Out 50 ms earlier', 'Out 50 ms later']) {
      expect(screen.getByRole('button', { name: n }).disabled, n).toBe(true);
    }
    expect(document.querySelector('.cf-strip')).toBeNull();
  });
  it('a drag on a handle opens the fix row', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 0, width: 400, height: 34, right: 500, bottom: 34, x: 100, y: 0, toJSON: () => ({}) });
    show(word);
    fireEvent.pointerDown(screen.getByRole('slider', { name: 'End' }), { clientX: 320, button: 0, pointerId: 1 });
    expect(document.querySelector('.cf-fix').getAttribute('data-open')).toBe('true');
  });
  it('mark the start and end of the part in hand as a draft that saves itself', async () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.0);
    const ports = { current: {} };
    show(word, { ports });
    act(() => ports.current.markIn());
    previewStore.currentTime.mockReturnValue(70.9);
    act(() => ports.current.markOut());
    expect(screen.getByRole('slider', { name: 'Start' }).getAttribute('aria-valuenow')).toBe('70');
    expect(screen.getByRole('slider', { name: 'End' }).getAttribute('aria-valuenow')).toBe('70.9');
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0].body).toEqual({ nudge: { in: 70, out: 70.9 } });
  });
  it('an in point past the out point (or an out before the in) is refused with a word, and nothing moves', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(75);
    const ports = { current: {} };
    show(word, { ports });
    act(() => ports.current.markIn());
    expect(screen.getByText(/after this part's end/)).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Start' }).getAttribute('aria-valuenow')).toBe('70.2');
  });
  it('with no film playing it says so', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(null);
    const ports = { current: {} };
    show(word, { ports });
    act(() => ports.current.markOut());
    expect(screen.getByText('Play the film first.')).toBeTruthy();
  });
});

describe('a dragged timing plays before it is saved (owner, 2026-11-22)', () => {
  it('publishes every unsaved span to the preview as a draft, and clears them when the card goes', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.0);
    const setDrafts = vi.spyOn(previewStore, 'setDrafts');
    const ports = { current: {} };
    const { unmount } = render(<MantineProvider><RowEditor ratingKey="77" row={word} ports={ports} /></MantineProvider>);
    act(() => ports.current.markIn());
    expect(setDrafts).toHaveBeenLastCalledWith({ w1: [70, 70.6] });
    unmount();
    expect(setDrafts).toHaveBeenLastCalledWith(null);
  });
});


describe('a bleep level for one cue (owner, 2026-11-22: "the global / movie / cue bleep volume")', () => {
  const bleeped = { ...word, effect: 'bleep' };
  beforeEach(() => { calls.length = 0; fail = null; vi.restoreAllMocks(); });
  const openLevel = async () => { await openEffects(); fireEvent.click(screen.getByRole('menuitem', { name: /^Bleep volume for this cue/ })); return screen.findByRole('group', { name: 'Bleep volume for this cue' }); };
  it('the cue level control writes PUT /cues/:id { bleepLevel }', async () => {
    vi.spyOn(previewStore, 'refresh').mockResolvedValue(true);
    const onChanged = show(bleeped, { filmLevel: 0.4 });
    await openLevel();
    // No level of its own: it follows the film, and a step starts from the film's level.
    expect(screen.getByLabelText('This cue level').textContent).toBe('Follows film (40 %)');
    expect(screen.getByRole('button', { name: 'Follow film' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'This cue louder' }));
    expect(screen.getByLabelText('This cue level').textContent).toBe('45 %');
    fireEvent.click(screen.getByRole('button', { name: 'This cue louder' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      { path: 'api/v1/content-filter/77/cues/w1', body: { bleepLevel: 0.45 }, method: 'PUT' },
      { path: 'api/v1/content-filter/77/cues/w1', body: { bleepLevel: 0.5 }, method: 'PUT' },
    ]);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
  it('Follow film writes null; a cue with its own level shows it', async () => {
    vi.spyOn(previewStore, 'refresh').mockResolvedValue(true);
    show({ ...bleeped, bleepLevel: 0.7 }, { filmLevel: 0.4 });
    await openLevel();
    expect(screen.getByLabelText('This cue level').textContent).toBe('70 %');
    fireEvent.click(screen.getByRole('button', { name: 'This cue quieter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Follow film' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map((c) => c.body)).toEqual([{ bleepLevel: 0.65 }, { bleepLevel: null }]);
    expect(screen.getByLabelText('This cue level').textContent).toBe('Follows film (40 %)');
  });
  it('only a single bleeped cue offers it', async () => {
    show(word, { filmLevel: 0.4 });
    await openEffects();
    expect(screen.queryByRole('menuitem', { name: /^Bleep volume for this cue/ })).toBeNull();
    cleanup();
    show({ ...bleeped, members: ['w1', 'w2'], id: 'subject:x' }, { filmLevel: 0.4 });
    await openEffects();
    expect(screen.queryByRole('menuitem', { name: /^Bleep volume for this cue/ })).toBeNull();
  });
  it('a muted cue that still holds a level offers the control in its effect menu', async () => {
    show({ ...word, effect: 'mute', bleepLevel: 0.7 }, { filmLevel: 0.4 });
    await openEffects();
    expect(screen.getByRole('menuitem', { name: /^Bleep volume for this cue/ })).toBeTruthy();
  });
  it('the port opens it (the part menu item)', async () => {
    const ports = { current: {} };
    show(bleeped, { ports, filmLevel: 0.4 });
    act(() => ports.current.openBleepLevel());
    expect(await screen.findByRole('group', { name: 'Bleep volume for this cue' })).toBeTruthy();
  });
  it('a failed save says so and shows the saved level again', async () => {
    vi.spyOn(previewStore, 'refresh').mockResolvedValue(true);
    show(bleeped, { filmLevel: 0.4 });
    await openLevel();
    fail = 'nope';
    fireEvent.click(screen.getByRole('button', { name: 'This cue louder' }));
    expect(await screen.findByText('nope')).toBeTruthy();
    expect(screen.getByLabelText('This cue level').textContent).toBe('Follows film (40 %)');
  });
});

describe('the part menu offers the cue bleep level on a single bleeped cue', async () => {
  const { partMenuItems } = await import('./PartMenu.jsx');
  it('a bleep cue has it, a mute or a group does not', () => {
    const has = (r) => partMenuItems(r).effectExtras.some(([, , action]) => action === 'bleep-level');
    expect(has({ ...word, effect: 'bleep' })).toBe(true);
    expect(has(word)).toBe(false);
    expect(has({ ...word, effect: 'bleep', members: ['a', 'b'], id: 'subject:x' })).toBe(false);
  });
  it('a cue holding a level keeps the control after it stops being a bleep, so it can be cleared', () => {
    const has = (r) => partMenuItems(r).effectExtras.some(([, , action]) => action === 'bleep-level');
    expect(has({ ...word, effect: 'mute', bleepLevel: 0.6 })).toBe(true);
    expect(has({ ...word, effect: 'mute', bleepLevel: null })).toBe(false);
  });
});

describe('the editing loop (owner, 2026-11-30)', () => {
  beforeEach(() => { calls.length = 0; fail = null; hold = null; vi.restoreAllMocks(); });
  it('I / O plays the whole part from 1 s before its in point to 1 s past its out', async () => {
    const play = vi.spyOn(previewStore, 'playSpan').mockImplementation(() => {});
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.9);
    show(word); // 70.2–70.6
    fireEvent.keyDown(screen.getByRole('slider', { name: 'End' }), { key: 'End' });
    await waitFor(() => expect(play).toHaveBeenCalled());
    const [from, to] = play.mock.calls.at(-1);
    expect(from).toBeCloseTo(69.2, 3); expect(to).toBeCloseTo(71.9, 3);
  });
  it('nudge moves the active edge, autosaves it, and plays the whole part', async () => {
    const play = vi.spyOn(previewStore, 'playSpan').mockImplementation(() => {});
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.6);
    const ports = { current: {} };
    show(word, { ports }); // 70.2-70.6
    act(() => ports.current.markOut());
    expect(ports.current.activeEdge()).toBe(1);
    act(() => { ports.current.nudge(-0.05); });
    expect(screen.getByRole('slider', { name: 'End' }).getAttribute('aria-valuenow')).toBe('70.55');
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0].body).toEqual({ nudge: { in: 70.2, out: 70.55 } });
    await waitFor(() => expect(play).toHaveBeenCalled());
    const [from, to] = play.mock.calls.at(-1);
    expect(from).toBeCloseTo(69.2, 3); expect(to).toBeCloseTo(71.55, 3);
  });
  it('dragging an edge loops around that edge; letting go plays the whole part', async () => {
    const play = vi.spyOn(previewStore, 'playSpan').mockImplementation(() => {});
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 0, width: 400, height: 34, right: 500, bottom: 34, x: 100, y: 0, toJSON: () => ({}) });
    show(word); // window 64–76 (12 s) over 400 px from x 100; the end edge 70.6 is at x 320
    const trk = document.querySelector('.cf-strip__track');
    fireEvent.pointerDown(screen.getByRole('slider', { name: 'End' }), { clientX: 320, button: 0, pointerId: 1 });
    fireEvent.pointerMove(trk, { clientX: 340, pointerId: 1 });
    const end = Number(screen.getByRole('slider', { name: 'End' }).getAttribute('aria-valuenow'));
    expect(end).toBeGreaterThan(70.6);
    expect(play.mock.calls.at(-1)[0]).toBeCloseTo(end - 1, 2); // 1 s before the moving end
    expect(play.mock.calls.at(-1)[1]).toBeCloseTo(end + 0.5, 2); // 0.5 s past it
    fireEvent.pointerUp(trk, { clientX: 340, pointerId: 1 });
    await waitFor(() => expect(play.mock.calls.at(-1)[0]).toBeCloseTo(69.2, 2)); // the whole part, from 1 s before the in
    expect(play.mock.calls.at(-1)[1]).toBeCloseTo(end + 1, 2);
  });
});

describe('the strip caption says why I / O are off (Task 10 review)', () => {
  beforeEach(() => { cleanup(); vi.restoreAllMocks(); });
  it('a part that plays: "this part plays as it is"', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.4);
    show({ ...word, acts: false });
    const label = document.querySelector('.cf-markmode');
    expect(label.getAttribute('data-mode')).toBe('none');
    expect(label.textContent).toBe('I/O off: this part plays as it is');
  });
  it('a run holds the film: "a run holds this film", never "Part N edges"', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.4);
    show(word, { busyText: 'A run holds this film: effects and timing can change when it finishes.' });
    const label = document.querySelector('.cf-markmode');
    expect(label.getAttribute('data-mode')).toBe('none');
    expect(label.textContent).toBe('I/O off: a run holds this film');
  });
  it('several parts together: "several parts together"', () => {
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(70.4);
    show({ ...word, id: 'subject:g', members: ['w1', 'w2'] });
    expect(document.querySelector('.cf-markmode').textContent).toBe('I/O off: several parts together');
  });
});
