import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

// The timing strip (owner, 2026-11-22: "a mini timeline with handlebars i can drag").
const calls = [];
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => { calls.push({ path, body, method }); return {}; } }));
const { previewStore } = await import('../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs');
const { TimingStrip, fineTimecode, spanText, windowFor, zoomWindow, panWindow, fitWindow, wheelFactor } = await import('./TimingStrip.jsx');
const { stripView } = await import('./stripView.js');
const { RowEditor } = await import('./RowEditor.jsx');
const { useReviewKeys } = await import('./useReviewKeys.js');

// jsdom has no layout: the track is 400 px wide from x = 100.
const BOX = { left: 100, top: 0, width: 400, height: 34, right: 500, bottom: 34, x: 100, y: 0, toJSON: () => ({}) };
if (!window.WheelEvent) window.WheelEvent = class WheelEvent extends MouseEvent { constructor(type, init = {}) { super(type, init); this.deltaX = init.deltaX ?? 0; this.deltaY = init.deltaY ?? 0; } };
globalThis.WheelEvent = window.WheelEvent;
if (!window.PointerEvent) window.PointerEvent = class PointerEvent extends MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; } };
const start = () => screen.getByRole('slider', { name: 'Start' });
const end = () => screen.getByRole('slider', { name: 'End' });

function Harness({ initial = [100, 104], disabled = false, onNotice = () => {} }) {
  const [span, setSpan] = useState(initial);
  return <><TimingStrip span={span} saved={initial} onChange={setSpan} onNotice={onNotice} disabled={disabled} /><output>{spanText(span)}</output></>;
}
const show = (props) => render(<Harness {...props} />);
const shown = () => document.querySelector('output').textContent;

beforeEach(() => {
  calls.length = 0;
  vi.restoreAllMocks();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
  vi.spyOn(previewStore, 'currentTime').mockReturnValue(null);
});
afterEach(() => { vi.useRealTimers(); });

describe('the strip shows every part in its window (2026-11-22: two bleeps close together)', () => {
  function Two() {
    const [span, setSpan] = useState([100, 101]);
    const [other, setOther] = useState([102, 103]);
    return <><TimingStrip span={span} saved={[100, 101]} onChange={setSpan}
      neighbours={[{ id: 'cue:n', span: other, saved: [102, 103], editable: true, family: 'audio', label: 'heck' }, { id: 'cue:far', span: [200, 201], saved: [200, 201], editable: true, label: 'far' }]}
      onNeighbourChange={(id, next) => { if (id === 'cue:n') setOther(next); }} /><output>{spanText(other)}</output></>;
  }
  it('draws a neighbour in the window with its own handles, and drags it as a draft', () => {
    render(<Two />);
    expect(document.querySelectorAll('.cf-strip__band.is-neighbour')).toHaveLength(1);
    const nStart = screen.getByRole('slider', { name: 'heck: Start' });
    // Window 94–107 over 400 px: 30.77 px per second; 102 s is x = 346.2.
    fireEvent.pointerDown(nStart, { clientX: 346, pointerId: 1 });
    fireEvent.pointerMove(nStart, { clientX: 331, pointerId: 1 });
    expect(document.querySelector('output').textContent).toMatch(/^1:41\.\d\d–1:43\.00/);
    fireEvent.pointerUp(nStart, { clientX: 331, pointerId: 1 });
    expect(screen.queryByRole('slider', { name: 'far: Start' })).toBeNull();
  });
});

describe('close parts never steal each other\'s handles, nor cross (review 2026-11-22)', () => {
  function Close() {
    const [span, setSpan] = useState([100, 101]);
    const [other, setOther] = useState([101.2, 102]);
    return <><TimingStrip span={span} saved={[100, 101]} onChange={setSpan}
      neighbours={[{ id: 'cue:n', span: other, saved: [101.2, 102], editable: true, family: 'audio', label: 'heck' }]}
      onNeighbourChange={(id, next) => setOther(next)} /><output data-x="own">{spanText(span)}</output><output data-x="n">{spanText(other)}</output></>;
  }
  const out = (k) => document.querySelector(`output[data-x="${k}"]`).textContent;
  it('a press takes the nearest edge, and a drag stops at the next part', () => {
    render(<Close />);
    // Window 94–107 over 400 px: 30.77 px per second. Own end 101 at x = 315.4; neighbour start 101.2 at x = 321.5.
    const track = document.querySelector('.cf-strip__track');
    fireEvent.pointerDown(track, { clientX: 321, pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: 336, pointerId: 1 });
    fireEvent.pointerUp(track, { clientX: 336, pointerId: 1 });
    expect(out('own')).toBe('1:40.00–1:41.00, 1 s');
    expect(out('n')).toMatch(/^1:41\.[3-9]\d/);
    // Own end dragged right stops at the neighbour's start.
    fireEvent.pointerDown(track, { clientX: 315, pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: 390, pointerId: 1 });
    fireEvent.pointerUp(track, { clientX: 390, pointerId: 1 });
    const nStart = Number(screen.getByRole('slider', { name: 'heck: Start' }).getAttribute('aria-valuenow'));
    expect(Number(end().getAttribute('aria-valuenow'))).toBeLessThanOrEqual(nStart);
  });
  it('Tab walks the handles in time order', () => {
    render(<Close />);
    expect([...document.querySelectorAll('[role="slider"]')].map((n) => n.getAttribute('aria-label'))).toEqual(['Start', 'End', 'heck: Start', 'heck: End']);
  });
});

describe('dragging feels exact (2026-11-22: "check the handlebars")', () => {
  it('a grab off-centre keeps its offset: the edge does not jump to the pointer', () => {
    show();
    // Start is 100 s at x = 250; grab 6 px right of it and do not move: nothing changes.
    fireEvent.pointerDown(start(), { clientX: 256, pointerId: 1 });
    fireEvent.pointerMove(start(), { clientX: 256, pointerId: 1 });
    expect(shown()).toBe('1:40.00–1:44.00, 4 s');
    fireEvent.pointerMove(start(), { clientX: 231, pointerId: 1 });
    expect(shown()).toBe('1:39.00–1:44.00, 5 s');
  });
  it('shows the time in a bubble while dragging, and the film follows the handle', () => {
    const seek = vi.spyOn(previewStore, 'seekTo');
    show();
    fireEvent.pointerDown(start(), { clientX: 250, pointerId: 1 });
    fireEvent.pointerMove(start(), { clientX: 225, pointerId: 1 });
    expect(document.querySelector('.cf-strip__bubble').textContent).toBe('1:39.00');
    expect(seek).toHaveBeenCalledWith(99);
    fireEvent.pointerUp(start(), { clientX: 225, pointerId: 1 });
    expect(document.querySelector('.cf-strip__bubble')).toBeNull();
  });
});

describe('band labels', () => {
  it('the part in hand carries its label inside the band, with the full name as the tooltip', () => {
    const word = { id: 'cue:w1', peekId: 'w1', members: ['w1'], kind: 'words', group: 'profanity', label: 'damn', modality: 'said', in: 100, out: 104, effect: 'mute', card: null, handFixed: false, unsure: [], reviewed: null };
    render(<MantineProvider><RowEditor ratingKey="77" row={word} /></MantineProvider>);
    const label = document.querySelector('.cf-strip__band:not(.is-neighbour) .cf-strip__bandlabel');
    expect(label.textContent).toBe('damn');
    expect(label.parentElement.getAttribute('title')).toBe('damn');
  });
});

describe('timing strip helpers', () => {
  it('shows hundredths, and the span with its length', () => {
    expect(fineTimecode(2664.3)).toBe('44:24.30');
    expect(spanText([2664.3, 2665.1])).toBe('44:24.30–44:25.10, 0.8 s');
  });
  it('the window is the part ± 6 s, ± half of a long part, at least 12 s, never before 0', () => {
    expect(windowFor([100, 104])).toEqual([94, 110]);
    expect(windowFor([100, 160])).toEqual([70, 190]);
    expect(windowFor([2, 2.5])).toEqual([0, 13]);
  });
});

describe('TimingStrip', () => {
  it('a handle dragged with the pointer does not keep the keyboard', () => {
    show();
    start().focus();
    fireEvent.pointerDown(start(), { clientX: 250, pointerId: 1 });
    fireEvent.pointerMove(start(), { clientX: 225, pointerId: 1 });
    fireEvent.pointerUp(start(), { clientX: 225, pointerId: 1 });
    expect(document.activeElement).not.toBe(start());
    // The mouse press itself takes no focus either.
    expect(fireEvent.mouseDown(end())).toBe(false);
  });
  it('a tick at the right edge carries no label (it ran over the readout)', () => {
    show();
    // Window 94–110: the 1:50 tick sits on the right edge.
    expect([...document.querySelectorAll('.cf-strip__label')].map((n) => n.textContent)).toEqual(['1:35', '1:40', '1:45']);
    expect(document.querySelectorAll('.cf-strip__tick.is-major').length).toBe(4);
  });
  it('times from an hour on read h:mm:ss', () => {
    expect(fineTimecode(3797.04)).toBe('1:03:17.04');
  });
  it('two handles are sliders with their time; ticks every second, a label every 5 s', () => {
    show();
    expect(start().getAttribute('aria-valuenow')).toBe('100');
    expect(end().getAttribute('aria-valuenow')).toBe('104');
    expect(end().getAttribute('aria-valuetext')).toBe('1:44.00');
    expect(document.querySelectorAll('.cf-strip__tick').length).toBe(17);
    expect([...document.querySelectorAll('.cf-strip__label')].map((n) => n.textContent)).toEqual(['1:35', '1:40', '1:45']);
  });
  it('dragging a handle moves that edge to the pointer', () => {
    show();
    // Window 94–110 over 400 px: 25 px per second. x = 225 is 99 s.
    fireEvent.pointerDown(start(), { clientX: 250, pointerId: 1 });
    fireEvent.pointerMove(start(), { clientX: 225, pointerId: 1 });
    expect(shown()).toBe('1:39.00–1:44.00, 5 s');
    fireEvent.pointerUp(start(), { clientX: 225, pointerId: 1 });
    // After release the pointer no longer moves it.
    fireEvent.pointerMove(start(), { clientX: 150, pointerId: 1 });
    expect(shown()).toBe('1:39.00–1:44.00, 5 s');
    fireEvent.pointerDown(end(), { clientX: 350, pointerId: 1 });
    fireEvent.pointerMove(end(), { clientX: 375, pointerId: 1 });
    expect(shown()).toBe('1:39.00–1:45.00, 6 s');
  });
  it('the start cannot pass the end: it stops 0.05 s short', () => {
    show();
    fireEvent.pointerDown(start(), { clientX: 250, pointerId: 1 });
    fireEvent.pointerMove(start(), { clientX: 480, pointerId: 1 });
    expect(start().getAttribute('aria-valuenow')).toBe('103.95');
  });
  it('a handle dragged to the edge widens the window when it is let go', () => {
    show();
    fireEvent.pointerDown(end(), { clientX: 350, pointerId: 1 });
    fireEvent.pointerMove(end(), { clientX: 900, pointerId: 1 });
    expect(end().getAttribute('aria-valuenow')).toBe('110');
    fireEvent.pointerUp(end(), { clientX: 900, pointerId: 1 });
    expect(end().getAttribute('aria-valuemax')).toBe('113');
  });
  it('← → move a focused handle by 50 ms, with Shift by 250 ms', () => {
    show();
    fireEvent.keyDown(start(), { key: 'ArrowLeft' });
    fireEvent.keyDown(start(), { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(end(), { key: 'ArrowRight' });
    expect(shown()).toBe('1:39.70–1:44.05, 4.35 s');
  });
  it('a handle key, a focus and a drag name the active edge', () => {
    const onActiveEdge = vi.fn();
    render(<TimingStrip span={[100, 104]} onActiveEdge={onActiveEdge} />);
    fireEvent.keyDown(end(), { key: 'ArrowRight' });
    expect(onActiveEdge).toHaveBeenLastCalledWith(1);
    fireEvent.focus(start());
    expect(onActiveEdge).toHaveBeenLastCalledWith(0);
    fireEvent.pointerDown(end(), { clientX: 420, button: 0, pointerId: 1 });
    expect(onActiveEdge).toHaveBeenLastCalledWith(1);
  });
  it('the handle named by activeEdge is is-active', () => {
    const { rerender } = render(<TimingStrip span={[100, 104]} activeEdge={0} />);
    expect(start().className).toContain('is-active');
    expect(end().className).not.toContain('is-active');
    rerender(<TimingStrip span={[100, 104]} activeEdge={1} />);
    expect(end().className).toContain('is-active');
    expect(start().className).not.toContain('is-active');
  });
  it('apiRef.nudge moves an edge by the step through the strip\'s own limits', () => {
    const apiRef = { current: null };
    const onChange = vi.fn();
    render(<TimingStrip span={[70.2, 70.6]} onChange={onChange} apiRef={apiRef} />);
    expect(apiRef.current.nudge(1, 0.05)).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith([70.2, 70.65]);
    expect(apiRef.current.nudge(0, 0.5)).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith([70.55, 70.6]); // stops at out - minGap (0.05)
  });
  it('apiRef.nudge refuses a disabled strip', () => {
    const apiRef = { current: null };
    const onChange = vi.fn();
    render(<TimingStrip span={[70.2, 70.6]} onChange={onChange} apiRef={apiRef} disabled />);
    expect(apiRef.current.nudge(1, 0.05)).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
  it('Home / End put a handle at the playhead; with no film playing it says so', () => {
    const onNotice = vi.fn();
    show({ onNotice });
    fireEvent.keyDown(start(), { key: 'Home' });
    expect(onNotice).toHaveBeenCalledWith('Play the film first.');
    previewStore.currentTime.mockReturnValue(101.25);
    fireEvent.keyDown(start(), { key: 'Home' });
    expect(shown()).toBe('1:41.25–1:44.00, 2.75 s');
  });
  it('draws the playhead while it is inside the window, and a click on the strip seeks there', () => {
    vi.useFakeTimers();
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show();
    expect(screen.getByTestId('playhead').style.display).toBe('none');
    previewStore.currentTime.mockReturnValue(102);
    act(() => { vi.advanceTimersByTime(20); }); // the next frame, not a 100 ms poll
    expect(screen.getByTestId('playhead').style.display).toBe('');
    expect(screen.getByTestId('playhead').style.left).toBe('50%');
    fireEvent.click(document.querySelector('.cf-strip__track'), { clientX: 200 });
    expect(seek).toHaveBeenCalledWith(98);
  });
  it('disabled (a run holds the film): the handles do not move', () => {
    show({ disabled: true });
    fireEvent.pointerDown(start(), { clientX: 250, pointerId: 1 });
    fireEvent.pointerMove(start(), { clientX: 225, pointerId: 1 });
    fireEvent.keyDown(end(), { key: 'ArrowRight' });
    expect(shown()).toBe('1:40.00–1:44.00, 4 s');
    expect(start().getAttribute('aria-disabled')).toBe('true');
    expect(start().tabIndex).toBe(-1);
  });
});

describe('the strip in the part card', () => {
  const word = { id: 'cue:w1', peekId: 'w1', members: ['w1'], kind: 'words', group: 'profanity', label: 'damn', modality: 'said', in: 100, out: 104, effect: 'mute', card: null, handFixed: true, unsure: [], reviewed: null, timing: 'refined' };
  const card = (props = {}) => render(<MantineProvider><RowEditor ratingKey="77" row={word} {...props} /></MantineProvider>);
  it('replaces the nudge buttons; a dragged span saves itself, with no Save button', async () => {
    card();
    expect(screen.queryByRole('button', { name: 'Start here' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Start [+-]/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Save timing/ })).toBeNull();
    fireEvent.pointerDown(end(), { clientX: 350, pointerId: 1 });
    fireEvent.pointerMove(end(), { clientX: 370, pointerId: 1 });
    fireEvent.pointerUp(end(), { clientX: 370, pointerId: 1 });
    expect(end().getAttribute('aria-valuetext')).toBe('1:44.80');
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 });
    expect(calls[0]).toEqual({ path: 'api/v1/content-filter/77/cues/w1', body: { nudge: { in: 100, out: 104.8 } }, method: 'PUT' });
  });
  it('Reset (the hand fix dropped) still posts a null nudge', async () => {
    card();
    fireEvent.click(screen.getByRole('button', { name: 'Fix it E' }));
    fireEvent.click(screen.getByRole('button', { name: /Back to measured timing/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ nudge: null });
  });
  it('while a run holds the film the strip and Save are locked', () => {
    card({ busyText: 'A refine is running.' });
    fireEvent.keyDown(end(), { key: 'ArrowRight' });
    expect(end().getAttribute('aria-valuetext')).toBe('1:44.00');
    expect(screen.queryByRole('button', { name: /^Save timing/ })).toBeNull();
  });
  it('a focused handle keeps ← → from the station keys (they seek the film everywhere else)', () => {
    const seekBy = vi.fn();
    function Station() { useReviewKeys({ seekBy }); return <RowEditor ratingKey="77" row={word} />; }
    render(<MantineProvider><Station /></MantineProvider>);
    end().focus();
    fireEvent.keyDown(end(), { key: 'ArrowRight' });
    expect(seekBy).not.toHaveBeenCalled();
    expect(end().getAttribute('aria-valuetext')).toBe('1:44.05');
    end().blur();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(seekBy).toHaveBeenCalledWith(1);
  });
});

describe('the part menu on the strip', () => {
  const own = { id: 'cue:own', label: 'darn' };
  const other = { id: 'cue:n', label: 'heck' };
  const strip = (onPartMenu) => render(<TimingStrip span={[100, 101]} saved={[100, 101]} row={own} onPartMenu={onPartMenu}
    neighbours={[{ id: 'cue:n', span: [102, 103], saved: [102, 103], editable: true, family: 'audio', label: 'heck', row: other }]} />);
  const rightClick = (clientX) => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY: 20 });
    document.querySelector('.cf-strip__track').dispatchEvent(ev);
    return ev;
  };
  // Window 94–107 over 400 px from x = 100: 30.77 px per second.
  it('right-click on a neighbour band opens its part menu', () => {
    const onPartMenu = vi.fn(); strip(onPartMenu);
    const ev = rightClick(362); // 102.5 s
    expect(onPartMenu).toHaveBeenCalledWith(other, { x: 362, y: 20 });
    expect(ev.defaultPrevented).toBe(true);
    rightClick(285); // 100.5 s: the part in hand
    expect(onPartMenu).toHaveBeenLastCalledWith(own, { x: 285, y: 20 });
  });
  it('right-click on empty strip track opens nothing', () => {
    const onPartMenu = vi.fn(); strip(onPartMenu);
    const ev = rightClick(423); // 104.5 s
    expect(onPartMenu).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });
});

it('a right-button press on a handle does not start a drag (it is the part menu)', () => {
  render(<Harness />);
  const before = shown();
  fireEvent.pointerDown(start(), { clientX: 250, button: 2, pointerId: 1 });
  fireEvent.pointerMove(start(), { clientX: 200, button: 2, pointerId: 1 });
  fireEvent.pointerUp(start(), { clientX: 200, button: 2, pointerId: 1 });
  expect(shown()).toBe(before);
});

describe('wheel zoom (owner, 2026-11-30: scroll wheel zooms the cue timeline)', () => {
  it('zooms around the pointer time, within 1 s to 10 min, never before 0', () => {
    expect(zoomWindow([94, 110], 102, 0.5)).toEqual([98, 106]); // the middle stays the middle
    expect(zoomWindow([94, 110], 94, 0.5)).toEqual([94, 102]); // the left edge stays put
    expect(zoomWindow([100, 101.2], 100.6, 0.5)).toEqual([100.1, 101.1]); // no narrower than 1 s
    expect(zoomWindow([0, 500], 250, 2)).toEqual([0, 600]); // no wider than 10 min, from 0
    expect(zoomWindow([2, 14], 8, 2)).toEqual([0, 24]); // would start at -4: held at 0
    expect(panWindow([94, 110], -100)).toEqual([0, 16]);
  });
  it('the wheel over the strip zooms in around the pointer and keeps the page from scrolling', () => {
    vi.useFakeTimers();
    show({ initial: [100, 104] }); // window 94–110 over a 400 px track at x 100
    const trackEl = document.querySelector('.cf-strip__track');
    const ev = new WheelEvent('wheel', { deltaY: -100, clientX: 300, bubbles: true, cancelable: true }); // pointer at 102 s
    act(() => { trackEl.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    act(() => { vi.advanceTimersByTime(20); }); // applied on the next frame
    // d3-zoom: 2 ** (100 * 0.002) zooms in by 1.149: 16 s → 13.93 s around 102
    const w = 16 * 2 ** -0.2;
    expect(parseFloat(start().style.left)).toBeCloseTo(((100 - (102 - w / 2)) / w) * 100, 1);
  });
  it('a save keeps the zoom when the saved span is still on screen', () => {
    vi.useFakeTimers();
    const { rerender } = render(<TimingStrip span={[100, 104]} saved={[100, 104]} />);
    const trackEl = document.querySelector('.cf-strip__track');
    act(() => { trackEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 300, bubbles: true, cancelable: true })); });
    act(() => { vi.advanceTimersByTime(20); });
    const zoomed = start().style.left;
    rerender(<TimingStrip span={[100.2, 104]} saved={[100.2, 104]} />);
    expect(start().style.left).not.toBe(zoomed); // the handle moved within the same window …
    const w = 16 * 2 ** -0.2;
    expect(parseFloat(start().style.left)).toBeCloseTo(((100.2 - (102 - w / 2)) / w) * 100, 1); // … not a re-framed one
  });
});

describe('panning and following the film (owner, 2026-11-30)', () => {
  const wheel = (init) => { const el = document.querySelector('.cf-strip__track'); const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, ...init }); act(() => { el.dispatchEvent(ev); }); act(() => { vi.advanceTimersByTime(20); }); return ev; };
  const left = () => parseFloat(start().style.left);
  it('Shift + wheel pans, whether the browser sends deltaY (Firefox) or turns it into deltaX (Chrome)', () => {
    vi.useFakeTimers();
    show({ initial: [100, 104] }); // window 94–110 over 400 px
    const before = left();
    wheel({ shiftKey: true, deltaX: 100, deltaY: 0 }); // Chrome: 100 px of a 400 px track = 4 s right
    expect(left()).toBeCloseTo(((100 - 98) / 16) * 100, 3);
    wheel({ shiftKey: true, deltaY: -100 }); // Firefox: 4 s back left
    expect(left()).toBeCloseTo(before, 3);
  });
  it('a seek outside the window centres the strip on the playhead at the same zoom', () => {
    vi.useFakeTimers();
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(null);
    show({ initial: [100, 104] }); // window 94–110 (16 s)
    previewStore.currentTime.mockReturnValue(300);
    act(() => { vi.advanceTimersByTime(300); }); // the follow check moves the window
    act(() => { vi.advanceTimersByTime(40); }); // the playhead's next frames draw in it
    expect(screen.getByTestId('playhead').style.display).toBe('');
    expect(parseFloat(screen.getByTestId('playhead').style.left)).toBeCloseTo(50, 1); // 292–308
    vi.useRealTimers();
  });
});

describe('moving a whole part (owner, 2026-11-30: the length is right, the place is not)', () => {
  // Window 94–110 s over 400 px from x = 100: 25 px a second. The part is 100–104 s (x 250–350).
  const trk = () => document.querySelector('.cf-strip__track');
  it('dragging inside the band moves both edges by the drag, keeping the length', () => {
    show({ initial: [100, 104] });
    fireEvent.pointerDown(trk(), { clientX: 300, button: 0, pointerId: 1 });
    fireEvent.pointerMove(trk(), { clientX: 340, pointerId: 1 }); // +1.6 s
    fireEvent.pointerUp(trk(), { clientX: 340, pointerId: 1 });
    expect(shown()).toBe('1:41.60–1:45.60, 4 s');
  });
  it('the moved part stops at 0 and at a neighbour, still keeping its length', () => {
    function Two() {
      const [span, setSpan] = useState([100, 104]);
      return <><TimingStrip span={span} saved={[100, 104]} onChange={setSpan}
        neighbours={[{ id: 'n', span: [105, 106], saved: [105, 106], editable: false, label: 'next' }]} /><output>{spanText(span)}</output></>;
    }
    render(<Two />);
    fireEvent.pointerDown(trk(), { clientX: 300, button: 0, pointerId: 1 });
    fireEvent.pointerMove(trk(), { clientX: 400, pointerId: 1 }); // +4 s would overlap 105–106
    fireEvent.pointerUp(trk(), { clientX: 400, pointerId: 1 });
    expect(shown()).toBe('1:41.00–1:45.00, 4 s');
  });
  it('a press on the band that does not move seeks the film there, as before', () => {
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show({ initial: [100, 104] });
    fireEvent.pointerDown(trk(), { clientX: 300, button: 0, pointerId: 1 });
    fireEvent.pointerUp(trk(), { clientX: 300, pointerId: 1 });
    fireEvent.click(trk(), { clientX: 300 });
    expect(seek).toHaveBeenCalledWith(102);
    expect(shown()).toBe('1:40.00–1:44.00, 4 s');
  });
});

describe('grabbing a handle (owner, 2026-11-30: the out handle kept moving the playhead instead)', () => {
  it('a press anywhere on the out handle grabs it, even 15 px past its edge, and never seeks', () => {
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show({ initial: [100, 104] }); // window 94–110 over 400 px from x 100: the end edge is at x 350
    fireEvent.pointerDown(end(), { clientX: 365, button: 0, pointerId: 1 });
    fireEvent.pointerMove(document.querySelector('.cf-strip__track'), { clientX: 390, pointerId: 1 }); // +1 s
    fireEvent.pointerUp(document.querySelector('.cf-strip__track'), { clientX: 390, pointerId: 1 });
    fireEvent.click(document.querySelector('.cf-strip__track'), { clientX: 390 });
    expect(shown()).toBe('1:40.00–1:45.00, 5 s');
    expect(seek.mock.calls.map((c) => c[0])).not.toContain(105.6);
  });
});

describe('a manual pan beats following the playhead (owner, 2026-11-30)', () => {
  it('after Shift+wheel the strip stays put while the film plays on; a pause then play follows again', () => {
    vi.useFakeTimers();
    let t = 100; vi.spyOn(previewStore, 'currentTime').mockImplementation(() => t);
    show({ initial: [100, 104] }); // window 94–110
    const trk = document.querySelector('.cf-strip__track');
    act(() => { trk.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, shiftKey: true, deltaY: -200, clientX: 300 })); }); // pan 8 s left: 86–102
    act(() => { vi.advanceTimersByTime(20); }); // the pan lands on the next frame
    const left = () => parseFloat(start().style.left);
    const panned = left();
    for (const x of [100.5, 101, 101.5, 102, 102.5, 103, 103.5]) { t = x; act(() => { vi.advanceTimersByTime(260); }); } // plays past 102
    expect(left()).toBeCloseTo(panned, 3); // no fight: the manual view holds
    act(() => { vi.advanceTimersByTime(260); }); act(() => { vi.advanceTimersByTime(260); }); act(() => { vi.advanceTimersByTime(260); }); // paused at 103.5
    t = 104; act(() => { vi.advanceTimersByTime(260); }); // plays again
    t = 104.3; act(() => { vi.advanceTimersByTime(260); });
    expect(left()).not.toBeCloseTo(panned, 1); // following again
    vi.useRealTimers();
  });
});


// The gesture table (owner, 2026-11-30, confirmed): ruler click seeks and drag pans; empty track
// drag selects a range and zooms to it; a neighbour's band takes focus; the wheel zooms d3-style.
describe('strip gestures (owner, 2026-11-30)', () => {
  // Window 94–110 s over 400 px from x = 100: 25 px a second. The part is 100–104 s (x 250–350).
  const trk = () => document.querySelector('.cf-strip__track');
  const ruler = () => document.querySelector('.cf-strip__ruler');
  const left = () => parseFloat(start().style.left);
  const frame = () => act(() => { vi.advanceTimersByTime(20); });
  const wheelAt = (init) => act(() => { trk().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, ...init })); });
  const press = (el, x0, x1 = x0) => {
    fireEvent.pointerDown(el, { clientX: x0, button: 0, pointerId: 1 });
    if (x1 !== x0) fireEvent.pointerMove(el, { clientX: x1, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: x1, pointerId: 1 });
    fireEvent.click(el, { clientX: x1 });
  };
  afterEach(() => { act(() => stripView.set(null)); });

  it('the wheel factor is d3-zoom\'s: 2 ** (dy * 0.002), lines × 16, pages × the track width, Ctrl × 10', () => {
    expect(wheelFactor({ deltaY: -100 }, 400)).toBeCloseTo(2 ** -0.2, 9);
    expect(wheelFactor({ deltaY: 3, deltaMode: 1 }, 400)).toBeCloseTo(2 ** (48 * 0.002), 9);
    expect(wheelFactor({ deltaY: 1, deltaMode: 2 }, 400)).toBeCloseTo(2 ** (400 * 0.002), 9);
    expect(wheelFactor({ deltaY: -10, ctrlKey: true }, 400)).toBeCloseTo(2 ** -0.2, 9);
    expect(1 / wheelFactor({ deltaY: -100 }, 400)).toBeLessThan(1.25); // gentler than the old notch
  });
  it('wheel deltas within one frame add up and apply once, on the frame', () => {
    vi.useFakeTimers();
    show({ initial: [100, 104] });
    const before = left();
    wheelAt({ deltaY: -50 }); wheelAt({ deltaY: -50 });
    expect(left()).toBe(before); // nothing until the frame
    frame();
    const w = 16 * 2 ** -0.2; // the same as one -100 step
    expect(left()).toBeCloseTo(((100 - (102 - w / 2)) / w) * 100, 1);
  });
  it('the ruler is grabbable; a click on it seeks', () => {
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show({ initial: [100, 104] });
    expect(ruler()).toBeTruthy();
    press(ruler(), 200);
    expect(seek).toHaveBeenCalledWith(98);
  });
  it('dragging the ruler pans the window, never seeks, and holds against the playhead follow', () => {
    vi.useFakeTimers();
    let t = 100; vi.spyOn(previewStore, 'currentTime').mockImplementation(() => t);
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show({ initial: [100, 104] });
    press(ruler(), 150, 450); // 300 px right = the window 12 s earlier: 82–98
    expect(left()).toBeCloseTo(((100 - 82) / 16) * 100, 3);
    expect(seek).not.toHaveBeenCalled();
    for (const x of [100.2, 100.4, 100.6]) { t = x; act(() => { vi.advanceTimersByTime(260); }); } // playing, outside the window
    expect(left()).toBeCloseTo(((100 - 82) / 16) * 100, 3); // the manual pan holds
  });
  it('double-click on the ruler fits the part in hand again', () => {
    show({ initial: [100, 104] });
    press(ruler(), 150, 450);
    fireEvent.doubleClick(ruler(), { clientX: 300 });
    expect(stripView.get()).toEqual(windowFor([100, 104]));
  });
  it('dragging on empty track draws a range, and letting go zooms the strip to it without seeking', () => {
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show({ initial: [100, 104] });
    fireEvent.pointerDown(trk(), { clientX: 125, button: 0, pointerId: 1 }); // 95 s
    fireEvent.pointerMove(trk(), { clientX: 225, pointerId: 1 }); // 99 s
    const band = document.querySelector('.cf-strip__range');
    expect(band).toBeTruthy();
    expect(parseFloat(band.style.left)).toBeCloseTo(6.25, 3);
    fireEvent.pointerUp(trk(), { clientX: 225, pointerId: 1 });
    fireEvent.click(trk(), { clientX: 225 });
    expect(stripView.get()).toEqual([95, 99]);
    expect(document.querySelector('.cf-strip__range')).toBeNull();
    expect(seek).not.toHaveBeenCalled();
    expect(shown()).toBe('1:40.00–1:44.00, 4 s'); // the part is untouched
  });
  it('a press on empty track that moves under 4 px is a click: it seeks', () => {
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    show({ initial: [100, 104] });
    press(trk(), 125, 127);
    expect(seek).toHaveBeenCalledWith(95.08);
    expect(stripView.get()).toEqual([94, 110]);
  });
  it('a press on a neighbour\'s band makes it the part in hand; the playhead stays', () => {
    const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
    const onPick = vi.fn();
    const other = { id: 'cue:n', label: 'heck' };
    render(<TimingStrip span={[100, 101]} saved={[100, 101]} row={{ id: 'cue:own', label: 'darn' }} onPick={onPick}
      neighbours={[{ id: 'cue:n', span: [102, 103], saved: [102, 103], editable: true, family: 'audio', label: 'heck', row: other }]} />);
    // Window 94–107 over 400 px: 30.77 px a second; the neighbour's band is x 346–377.
    press(trk(), 362, 380);
    expect(onPick).toHaveBeenCalledWith(other);
    expect(seek).not.toHaveBeenCalled();
    expect(screen.getByRole('slider', { name: 'heck: Start' }).getAttribute('aria-valuenow')).toBe('102'); // not moved
  });
  it('a press on the part in hand\'s band still moves it (unchanged)', () => {
    show({ initial: [100, 104] });
    press(trk(), 300, 340);
    expect(shown()).toBe('1:41.60–1:45.60, 4 s');
  });
  it('a window requested from the lanes is the one the strip shows', () => {
    show({ initial: [100, 104] });
    act(() => stripView.request([200, 230]));
    expect(stripView.get()).toEqual([200, 230]);
  });
  it('a requested range keeps within 1 s to 10 min and never starts before 0', () => {
    expect(fitWindow([5, 5.2])).toEqual([4.6, 5.6]);
    expect(fitWindow([0, 1800])).toEqual([600, 1200]);
    expect(fitWindow([-3, 4])).toEqual([0, 7]);
    expect(fitWindow([9, 2])).toEqual([2, 9]);
  });
});

describe('the strip in the part card picks a neighbour', () => {
  it('passes a neighbour press to the page as a pick that keeps the playhead', () => {
    const word = { id: 'cue:w1', peekId: 'w1', members: ['w1'], kind: 'words', group: 'profanity', label: 'damn', modality: 'said', in: 100, out: 101, effect: 'mute', card: null, handFixed: false, unsure: [], reviewed: null, timing: 'refined' };
    const next = { ...word, id: 'cue:w2', peekId: 'w2', members: ['w2'], label: 'heck', in: 102, out: 103 };
    const onPickPart = vi.fn();
    render(<MantineProvider><RowEditor ratingKey="77" row={word} neighbours={[word, next]} onPickPart={onPickPart} /></MantineProvider>);
    const trk = document.querySelector('.cf-strip__track');
    fireEvent.pointerDown(trk, { clientX: 362, button: 0, pointerId: 1 });
    fireEvent.pointerUp(trk, { clientX: 362, pointerId: 1 });
    expect(onPickPart).toHaveBeenCalledWith(next);
  });
});

describe('a part in hand that overlaps a neighbour (Task 10: a new part marked across one)', () => {
  function Over({ other = [101.5, 103], channel = 'audio' }) {
    const [span, setSpan] = useState([100, 102]);
    return <><TimingStrip span={span} saved={[100, 102]} onChange={setSpan} channel="audio"
      neighbours={[{ id: 'cue:n', span: other, saved: other, editable: false, family: 'audio', channel, label: 'heck' }]} /><output>{spanText(span)}</output></>;
  }
  it('a neighbour on another channel crossing it is no overlap, and does not limit its handles either', () => {
    render(<Over channel="picture" />);
    expect(document.querySelector('.cf-strip__band:not(.is-neighbour)').classList.contains('is-overlap')).toBe(false);
    const e = end();
    e.focus();
    fireEvent.keyDown(e, { key: 'ArrowRight' });
    expect(shown()).toMatch(/^1:40\.00–1:42\.05/);
  });
  it('hatches its band, and the neighbour it crosses does not limit its handles', () => {
    render(<Over />);
    const own = document.querySelector('.cf-strip__band:not(.is-neighbour)');
    expect(own.classList.contains('is-overlap')).toBe(true);
    const e = end();
    e.focus();
    fireEvent.keyDown(e, { key: 'ArrowRight' });
    expect(shown()).toMatch(/^1:40\.00–1:42\.05/);
  });
  it('a neighbour that only touches it is not an overlap, and still stops the edge', () => {
    render(<Over other={[102, 103]} />);
    expect(document.querySelector('.cf-strip__band:not(.is-neighbour)').classList.contains('is-overlap')).toBe(false);
    const e = end();
    e.focus();
    fireEvent.keyDown(e, { key: 'ArrowRight' });
    expect(shown()).toMatch(/^1:40\.00–1:42\.00/);
  });
});

describe('the part in hand off the window', () => {
  it('draws no band when the strip shows another stretch of the film (it left a sliver at the edge)', () => {
    render(<Harness initial={[100, 104]} />);
    expect(document.querySelector('.cf-strip__band:not(.is-neighbour)')).toBeTruthy();
    act(() => { stripView.request([200, 212]); });
    expect(document.querySelector('.cf-strip__band:not(.is-neighbour)')).toBeNull();
  });
});

describe('the waveform on the strip (Task 13)', () => {
  it('with no peaks, the strip has no canvas and no wave class', () => {
    show();
    expect(document.querySelector('.cf-strip canvas')).toBeNull();
    expect(document.querySelector('.cf-strip__track.has-wave')).toBeNull();
  });
  it('with peaks over the window, the wave sits in the track and the track says so', async () => {
    const { reviewPeaks } = await import('./reviewPeaks.js');
    reviewPeaks.setClips('42', [{ name: 'a', start: 90, end: 112, url: '/c/a.mp4', peaksUrl: '/p/a' }]);
    const peaks = btoa(String.fromCharCode(...Array.from({ length: 22 * 200 }, (_, i) => i % 200)));
    const api = async () => ({ v: 1, start: 90, end: 112, rate: 200, peaks });
    const { usePeaks } = await import('./reviewPeaks.js');
    // The strip uses the default api (mocked above to answer {}); seed the cache through the hook's own api instead.
    const { renderHook } = await import('@testing-library/react');
    renderHook(() => usePeaks(94, 108, { api }));
    await waitFor(() => expect(reviewPeaks.loaded('/p/a')).toBeTruthy());
    show();
    expect(document.querySelector('.cf-strip__track canvas.cf-strip__wave[data-wave="on"]')).not.toBeNull();
    expect(document.querySelector('.cf-strip__track.has-wave')).not.toBeNull();
    reviewPeaks.setClips(null, []);
  });
});
