import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { ReviewTimeline } from './ReviewTimeline.jsx';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { stripView } from './stripView.js';

if (!window.PointerEvent) window.PointerEvent = class PointerEvent extends MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; } };

const rows = [
  { id: 'cue:a', kind: 'words', label: 'damn', effect: 'mute', in: 10, out: 10.5, verdict: null, reviewed: null },
  { id: 'cue:b', kind: 'words', label: 'hell', effect: 'bleep', in: 500, out: 500.5, verdict: { verdict: 'redo' }, reviewed: { by: 'x' } },
  { id: 'subject:c', kind: 'picture', label: 'Billboard', effect: 'blur', in: 520, out: 530, verdict: null, reviewed: null },
  { id: 'scene:d', kind: 'scenes', label: 'Fight', effect: 'skip-card', in: 900, out: 960, verdict: null, reviewed: null },
];
const show = (props = {}) => render(<MantineProvider><ReviewTimeline rows={rows} selectedId={null} onSelect={() => {}} {...props} /></MantineProvider>);
const marks = (lane) => [...document.querySelectorAll(`[data-lane="${lane}"] [data-mark]`)].map((n) => n.getAttribute('data-mark'));
const mark = (lane, id) => document.querySelector(`[data-lane="${lane}"] [data-mark="${id}"]`);

describe('ReviewTimeline', () => {
  it('draws every row in scope on the full-film lane, colored by action', () => {
    show();
    expect(marks('film')).toEqual(['cue:a', 'cue:b', 'subject:c', 'scene:d']);
    expect(mark('film', 'cue:a').className).toContain('is-mute');
    expect(mark('film', 'cue:b').className).toContain('is-bleep');
    expect(mark('film', 'subject:c').className).toContain('is-blur');
    expect(mark('film', 'scene:d').className).toContain('is-skip');
  });
  it('highlights the cursor and flags redo marks', () => {
    show({ selectedId: 'cue:b' });
    expect(mark('film', 'cue:b').className).toContain('is-cursor');
    expect(mark('film', 'cue:b').className).toContain('is-redo');
    expect(mark('film', 'cue:a').className).not.toContain('is-cursor');
  });
  it('the window lane shows only rows near the cursor', () => {
    show({ selectedId: 'cue:b' });
    expect(marks('window')).toEqual(['cue:b', 'subject:c']);
  });
  it('clicking a mark moves the cursor to that row', () => {
    const onSelect = vi.fn(); show({ onSelect });
    fireEvent.click(mark('film', 'scene:d'));
    expect(onSelect).toHaveBeenCalledWith(rows[3]);
  });
  it('draws only the rows it is given (scope narrows it)', () => {
    show({ rows: rows.filter((r) => r.kind === 'words') });
    expect(marks('film')).toEqual(['cue:a', 'cue:b']);
  });
  it('says so when scope is empty', () => {
    show({ rows: [] }); expect(screen.getByText(/Nothing in this view/)).toBeTruthy();
  });

  // Owner, 2026-11-22: "anything on a timeline, you click it, it should go there".
  describe('a click anywhere on a lane goes there', () => {
    const BOX = { left: 0, top: 0, width: 960, height: 24, right: 960, bottom: 24, x: 0, y: 0, toJSON: () => ({}) };
    const track = (lane) => document.querySelector(`[data-lane="${lane}"] .cf-timeline__track`);
    it('a press on empty track seeks the film to that time and keeps the part in hand', () => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
      const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
      const onSelect = vi.fn(); show({ onSelect });
      // The film lane spans 0–960 s over 960 px: x = 300 is 300 s, far from every mark.
      fireEvent.pointerDown(track('film'), { clientX: 300, button: 0 });
      fireEvent.pointerUp(track('film'), { clientX: 300, button: 0 });
      expect(seek).toHaveBeenCalledWith(300);
      expect(onSelect).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });
    it('on the Film lane a press beside a mark seeks: only a direct hit takes a part (2026-11-30)', () => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
      const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
      const onSelect = vi.fn(); show({ onSelect });
      fireEvent.pointerDown(track('film'), { clientX: 504, button: 0 }); // 3.5 px past cue:b's end
      fireEvent.pointerUp(track('film'), { clientX: 504, button: 0 });
      expect(onSelect).not.toHaveBeenCalled();
      expect(seek).toHaveBeenCalledWith(504);
      vi.restoreAllMocks();
    });
    it('on the Near lane a press within 6 px of a mark takes that part', () => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
      vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
      const onSelect = vi.fn(); show({ onSelect, selectedId: 'cue:b' });
      // Near is 455–545 s over 960 px: cue:b starts at 480 px; 476 px is 4 px before it.
      fireEvent.pointerDown(track('window'), { clientX: 476, button: 0 });
      expect(onSelect).toHaveBeenCalledWith(rows[1]);
      vi.restoreAllMocks();
    });
    it('dragging selects a range: a band while dragging, and the timing strip zooms to it on release (2026-11-30)', () => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
      const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
      const asked = vi.fn(); const off = stripView.onRequest(asked);
      const onSelect = vi.fn(); show({ onSelect });
      fireEvent.pointerDown(track('film'), { clientX: 300, button: 0 });
      fireEvent.pointerMove(track('film'), { clientX: 400 });
      const band = document.querySelector('[data-lane="film"] .cf-timeline__range');
      expect(band).toBeTruthy();
      expect(band.style.left).toBe('31.25%');
      fireEvent.pointerUp(track('film'), { clientX: 410 });
      expect(asked).toHaveBeenCalledWith([300, 410]);
      expect(seek).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
      expect(document.querySelector('.cf-timeline__range')).toBeNull();
      off(); vi.restoreAllMocks();
    });
    it('a press that moves under 4 px is still a click: it seeks', () => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
      const seek = vi.spyOn(previewStore, 'seekTo').mockImplementation(() => {});
      const asked = vi.fn(); const off = stripView.onRequest(asked);
      show();
      fireEvent.pointerDown(track('film'), { clientX: 300, button: 0 });
      fireEvent.pointerMove(track('film'), { clientX: 303 });
      fireEvent.pointerUp(track('film'), { clientX: 303 });
      expect(seek).toHaveBeenCalledWith(303);
      expect(asked).not.toHaveBeenCalled();
      off(); vi.restoreAllMocks();
    });
    it('hovering a lane shows the time under the pointer', () => {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(BOX);
      show();
      fireEvent.pointerMove(track('film'), { clientX: 300 });
      expect(document.querySelector('[data-lane="film"] .cf-timeline__hovertime').textContent).toBe('5:00.0');
      vi.restoreAllMocks();
    });
    it('the window lane is named Near, its range in a tooltip, so its label never changes width', () => {
      show({ selectedId: 'cue:b' });
      const label = document.querySelector('[data-lane="window"] .cf-timeline__label');
      expect(label.textContent).toBe('Near');
      expect(label.getAttribute('title')).toMatch(/–/);
    });
    it('both lanes draw the playhead', () => {
      vi.spyOn(previewStore, 'currentTime').mockReturnValue(505);
      show({ selectedId: 'cue:b' });
      const heads = [...document.querySelectorAll('.cf-timeline__playhead')];
      expect(heads).toHaveLength(2);
      expect(heads.every((h) => h.style.display !== 'none')).toBe(true);
      vi.restoreAllMocks();
    });
  });
});


describe('the part menu on the timeline', () => {
  it('right-click a mark opens the part menu', () => {
    const onPartMenu = vi.fn(); const onSelect = vi.fn();
    show({ onPartMenu, onSelect });
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 40 });
    mark('film', 'subject:c').dispatchEvent(ev);
    expect(onPartMenu).toHaveBeenCalledWith(rows[2], { x: 120, y: 40 });
    expect(ev.defaultPrevented).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('the zoomed views on the lanes (owner, 2026-11-30)', () => {
  afterEach(() => { act(() => stripView.set(null)); vi.useRealTimers(); vi.restoreAllMocks(); });
  it('the Film lane outlines Near; both lanes outline the timing strip', () => {
    show({ selectedId: 'cue:b' });
    expect(document.querySelector('[data-lane="film"] [data-view="near"]')).toBeTruthy();
    expect(document.querySelector('[data-view="strip"]')).toBeNull();
    act(() => stripView.set([495, 510]));
    expect(document.querySelector('[data-lane="film"] [data-view="strip"]')).toBeTruthy();
    expect(document.querySelector('[data-lane="window"] [data-view="strip"]')).toBeTruthy();
  });
  it('Near follows the playhead once the film leaves it, until another part is taken', () => {
    vi.useFakeTimers();
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(880);
    const { rerender } = show({ selectedId: 'cue:b' });
    expect(marks('window')).toEqual(['cue:b', 'subject:c']);
    act(() => { vi.advanceTimersByTime(300); });
    expect(marks('window')).toEqual(['scene:d']); // 835–925 s around the playhead
    previewStore.currentTime.mockReturnValue(null);
    rerender(<MantineProvider><ReviewTimeline rows={rows} selectedId="cue:a" onSelect={() => {}} /></MantineProvider>);
    expect(marks('window')).toEqual(['cue:a']);
  });
});

