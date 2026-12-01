import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { useReviewKeys } from './useReviewKeys.js';

const handlers = () => ({ fix: vi.fn(), nudge: vi.fn(), moved: vi.fn(), seekBy: vi.fn(), markIn: vi.fn(), markOut: vi.fn(), next: vi.fn(), prev: vi.fn(), replay: vi.fn(), togglePlay: vi.fn(), playWithout: vi.fn(), refine: vi.fn(), refineAll: vi.fn(), rework: vi.fn(), bleepLevel: vi.fn(), verdict: vi.fn(), undo: vi.fn(), effect: vi.fn(), help: vi.fn(), escape: vi.fn(() => false) });
function Host({ h }) {
  const { redoOpen } = useReviewKeys(h);
  return (<div><input data-testid="text" /><input type="radio" data-testid="radio" /><video data-testid="video" tabIndex={0} />{redoOpen ? <span>redo-open</span> : null}</div>);
}
const press = (key, init = {}, target = document.body) => fireEvent.keyDown(target, { key, ...init });
afterEach(() => { document.body.innerHTML = ''; });

describe('useReviewKeys', () => {
  it('F keeps it filtered, L lets it play, E fixes it (spec decision 7)', () => {
    const h = handlers(); render(<Host h={h} />);
    press('f'); expect(h.verdict).toHaveBeenCalledWith('approve', undefined);
    press('l'); expect(h.verdict).toHaveBeenCalledWith('remove', undefined);
    press('e'); expect(h.fix).toHaveBeenCalledTimes(1);
    expect(h.effect).not.toHaveBeenCalled();
  });
  it('letter keys fire by physical code under a non-Latin layout', () => {
    const h = handlers(); render(<Host h={h} />);
    press('ㄹ', { code: 'KeyF' }); expect(h.verdict).toHaveBeenLastCalledWith('approve', undefined);
    press('ㅣ', { code: 'KeyL' }); expect(h.verdict).toHaveBeenLastCalledWith('remove', undefined);
    press('ㄷ', { code: 'KeyE' }); expect(h.fix).toHaveBeenCalledTimes(1);
    press('ㅡ', { code: 'KeyM' }); expect(h.effect).toHaveBeenLastCalledWith('m');
    press('ㅐ', { code: 'KeyO' }); expect(h.markOut).toHaveBeenCalledTimes(1);
  });
  it('typing Korean into an input still triggers nothing', () => {
    const h = handlers(); render(<Host h={h} />);
    const t = screen.getByTestId('text'); t.focus();
    press('ㄹ', { code: 'KeyF' }, t); press('ㅣ', { code: 'KeyL' }, t); press('ㄷ', { code: 'KeyE' }, t);
    press('ㄹ', { code: 'KeyF', isComposing: true }, document.body);
    expect(h.verdict).not.toHaveBeenCalled(); expect(h.fix).not.toHaveBeenCalled();
  });
  it('Shift+F does not approve', () => {
    const h = handlers(); render(<Host h={h} />);
    press('F', { code: 'KeyF', shiftKey: true }); press('L', { code: 'KeyL', shiftKey: true });
    expect(h.verdict).not.toHaveBeenCalled();
  });
  it('A and X only say where the verb went', () => {
    const h = handlers(); render(<Host h={h} />);
    press('a'); press('x');
    expect(h.verdict).not.toHaveBeenCalled();
    expect(h.moved.mock.calls).toEqual([['A', 'F', 'Keep it filtered'], ['X', 'L', 'Let it play']]);
  });
  it(', and . nudge 50 ms; with Shift 250 ms, matched by code; they repeat', () => {
    const h = handlers(); render(<Host h={h} />);
    press(',', { code: 'Comma' }); expect(h.nudge).toHaveBeenLastCalledWith(-0.05);
    press('.', { code: 'Period' }); expect(h.nudge).toHaveBeenLastCalledWith(0.05);
    press('<', { code: 'Comma', shiftKey: true }); expect(h.nudge).toHaveBeenLastCalledWith(-0.25);
    press('>', { code: 'Period', shiftKey: true, repeat: true }); expect(h.nudge).toHaveBeenLastCalledWith(0.25);
  });
  it('with the part keys off (the Approve tab) only Space, ? and Esc work', () => {
    const h = handlers();
    const Quiet = () => { useReviewKeys(h, { partKeys: false }); return null; };
    render(<Quiet />);
    press('a'); press('ArrowRight'); press('Enter'); press('d'); press('m'); press('r');
    expect(h.verdict).not.toHaveBeenCalled(); expect(h.next).not.toHaveBeenCalled(); expect(h.replay).not.toHaveBeenCalled();
    expect(h.effect).not.toHaveBeenCalled(); expect(h.refine).not.toHaveBeenCalled();
    press(' '); expect(h.togglePlay).toHaveBeenCalledTimes(1);
    press('?'); expect(h.help).toHaveBeenCalledTimes(1);
    press('Escape'); expect(h.escape).toHaveBeenCalledTimes(1);
  });
  it('/ adds a part at the playhead and S saves it (hand-added parts, owner 2026-11-30)', () => {
    const h = { ...handlers(), addPart: vi.fn(), save: vi.fn() }; render(<Host h={h} />);
    press('/'); expect(h.addPart).toHaveBeenCalledTimes(1);
    press('s'); expect(h.save).toHaveBeenCalledTimes(1);
    // Typing a label never adds or saves.
    screen.getByTestId('text').focus();
    press('s', {}, screen.getByTestId('text')); press('/', {}, screen.getByTestId('text'));
    expect(h.save).toHaveBeenCalledTimes(1); expect(h.addPart).toHaveBeenCalledTimes(1);
  });
  it('an open dropdown (a combobox listing its options) keeps every key, Esc included', () => {
    const h = handlers(); render(<Host h={h} />);
    const input = screen.getByTestId('text');
    input.setAttribute('aria-haspopup', 'listbox'); input.setAttribute('aria-expanded', 'true'); input.readOnly = true;
    input.focus();
    press('Escape', {}, input); press('ArrowRight', {}, input); press('Enter', {}, input);
    expect(h.escape).not.toHaveBeenCalled(); expect(h.seekBy).not.toHaveBeenCalled(); expect(h.replay).not.toHaveBeenCalled();
  });
  it('Esc in a text field still reaches the station (it cancels a draft part)', () => {
    const h = handlers(); render(<Host h={h} />);
    press('Escape', {}, screen.getByTestId('text'));
    expect(h.escape).toHaveBeenCalledTimes(1);
  });
  it('I and O mark the in and out points of the part in hand (owner, 2026-11-22)', () => {
    const h = handlers(); render(<Host h={h} />);
    press('i'); press('o');
    expect(h.markIn).toHaveBeenCalledTimes(1); expect(h.markOut).toHaveBeenCalledTimes(1);
    expect(h.effect).not.toHaveBeenCalled();
  });
  it('H is an effect key (hide picture)', () => {
    const h = handlers(); render(<Host h={h} />);
    press('h'); expect(h.effect).toHaveBeenCalledWith('h');
  });
  it('maps the keymap to handlers (design cf-journey, 2026-11-21)', () => {
    const h = handlers(); render(<Host h={h} />);
    press('PageDown'); expect(h.next).toHaveBeenCalledTimes(1);
    press('PageUp'); expect(h.prev).toHaveBeenCalledTimes(1);
    press('ArrowRight'); expect(h.seekBy).toHaveBeenLastCalledWith(1); // ← → seek (owner, 2026-11-30)
    press('ArrowLeft', { shiftKey: true }); expect(h.seekBy).toHaveBeenLastCalledWith(-5);
    press('Tab'); press('Tab', { shiftKey: true });
    expect(h.next).toHaveBeenCalledTimes(1); expect(h.prev).toHaveBeenCalledTimes(1); // Tab is the browser's again
    press(' '); expect(h.togglePlay).toHaveBeenCalledTimes(1); expect(h.replay).not.toHaveBeenCalled();
    press('Enter'); expect(h.replay).toHaveBeenCalledTimes(1);
    press('w'); expect(h.playWithout).toHaveBeenCalledTimes(1);
    press('f'); press('l');
    expect(h.verdict.mock.calls.map((c) => c[0])).toEqual(['approve', 'remove']);
    press('i'); expect(h.verdict).toHaveBeenCalledTimes(2); expect(h.markIn).toHaveBeenCalledTimes(1);
    press('r'); expect(h.refine).toHaveBeenCalledTimes(1);
    press('R', { shiftKey: true }); expect(h.refineAll).toHaveBeenCalledTimes(1); expect(h.refine).toHaveBeenCalledTimes(1);
    press('u'); expect(h.undo).toHaveBeenCalled();
    press('m'); press('p'); press('b'); press('k');
    expect(h.effect.mock.calls.map((c) => c[0])).toEqual(['m', 'p', 'b', 'k']);
    press('['); press(']'); expect(h.bleepLevel.mock.calls.map((c) => c[0])).toEqual([-0.05, 0.05]);
    press('D', { shiftKey: true }); expect(h.rework).toHaveBeenCalledTimes(1);
    press('?', { shiftKey: true }); expect(h.help).toHaveBeenCalled();
  });
  it('Space is play/pause even with a button focused, and blurs the button (no page outline)', () => {
    const h = handlers();
    render(<><Host h={h} /><button type="button" data-testid="btn">b</button></>);
    const btn = screen.getByTestId('btn'); btn.focus();
    const notPrevented = fireEvent.keyDown(btn, { key: ' ' });
    expect(notPrevented).toBe(false);
    expect(h.togglePlay).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(btn);
  });
  it('a focused button keeps Enter for itself', () => {
    const h = handlers();
    render(<><Host h={h} /><button type="button" data-testid="btn">b</button></>);
    screen.getByTestId('btn').focus();
    expect(fireEvent.keyDown(screen.getByTestId('btn'), { key: 'Enter' })).toBe(true);
    expect(h.replay).not.toHaveBeenCalled();
  });
  it('D opens the reason picker: 1-4 pick a reason, Enter none, Escape cancels', () => {
    const h = handlers(); render(<Host h={h} />);
    press('d'); expect(screen.getByText('redo-open')).toBeTruthy();
    press('3'); expect(h.verdict).toHaveBeenLastCalledWith('redo', 'action');
    expect(screen.queryByText('redo-open')).toBeNull();
    press('d'); press('Enter'); expect(h.verdict).toHaveBeenLastCalledWith('redo', undefined);
    press('d'); press('Escape'); expect(screen.queryByText('redo-open')).toBeNull();
    expect(h.verdict).toHaveBeenCalledTimes(2);
    press('d'); press('1'); press('d'); press('2'); press('d'); press('4');
    expect(h.verdict.mock.calls.slice(2).map((c) => c[1])).toEqual(['edges', 'category', 'timing']);
  });
  it('keys still drive review when the video element has focus (Review Focus 1)', () => {
    const h = handlers(); render(<Host h={h} />);
    const video = screen.getByTestId('video'); video.focus();
    expect(document.activeElement).toBe(video);
    const notPrevented = fireEvent.keyDown(video, { key: 'f' });
    expect(h.verdict).toHaveBeenCalledWith('approve', undefined);
    expect(notPrevented).toBe(false); // default prevented: the video does not also react
    fireEvent.keyDown(video, { key: 'PageDown' }); expect(h.next).toHaveBeenCalled();
  });
  it('does not fire inside a text input, but does with a radio focused', () => {
    const h = handlers(); render(<Host h={h} />);
    screen.getByTestId('text').focus(); press('f', {}, screen.getByTestId('text'));
    expect(h.verdict).not.toHaveBeenCalled();
    screen.getByTestId('radio').focus(); press('f', {}, screen.getByTestId('radio'));
    expect(h.verdict).toHaveBeenCalledTimes(1);
  });
  it('ignores held-key repeats for verdicts and modified keys', () => {
    const h = handlers(); render(<Host h={h} />);
    press('f', { repeat: true }); press('f', { ctrlKey: true }); press('f', { metaKey: true });
    expect(h.verdict).not.toHaveBeenCalled();
    press('PageDown', { repeat: true }); expect(h.next).toHaveBeenCalled();
    press('ArrowRight', { repeat: true }); expect(h.seekBy).toHaveBeenCalled(); // held ← → keep seeking
  });
  it('has a named no-op hook for the bleep level keys', () => {
    const h = handlers(); render(<Host h={h} />);
    expect(() => { press('['); press(']'); }).not.toThrow();
    document.body.innerHTML = '';
    const lvl = vi.fn(); render(<Host h={{ ...handlers(), bleepLevel: lvl }} />);
    press(']'); press('['); expect(lvl.mock.calls.map((c) => c[0])).toEqual([0.05, -0.05]);
  });
  it('while the help sheet is open, verdict and action keys do nothing; ? still closes it', () => {
    const h = { ...handlers(), helpOpen: true };
    render(<Host h={h} />);
    for (const k of ['f', 'l', 'r', 'w', 'm', 'ArrowRight', ' ', 'Enter']) press(k);
    expect(h.verdict).not.toHaveBeenCalled(); expect(h.refine).not.toHaveBeenCalled(); expect(h.playWithout).not.toHaveBeenCalled(); expect(h.effect).not.toHaveBeenCalled();
    expect(h.next).not.toHaveBeenCalled(); expect(h.replay).not.toHaveBeenCalled(); expect(h.togglePlay).not.toHaveBeenCalled();
    press('?', { shiftKey: true }); expect(h.escape).toHaveBeenCalled();
  });
});
