import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { fileURLToPath } from 'node:url';
import * as sass from 'sass';
import Keypad, { REJECT_WORD } from "./Keypad.jsx";

vi.mock("../../../../../frontend/src/lib/fkb.js", () => ({ screenOff: vi.fn() }));
vi.mock("../schoolLog.js", () => ({
  schoolLog: { selfService: vi.fn(), selfServiceDebug: vi.fn(), selfServiceError: vi.fn() },
}));

const PAST_SETTLE_MS = 500;

const entryText = () => screen.getByTestId('selfservice-entry').textContent;

const schoolStylesheet = sass.compile(
  fileURLToPath(new URL("../School.scss", import.meta.url)),
).css.replace(/\s+/g, ' ');

const styleRule = (selector) => schoolStylesheet.match(
  new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`),
)?.[1] ?? '';

const jab = (name) => {
  const key = screen.getByRole('button', { name });
  fireEvent.pointerDown(key);
  fireEvent.click(key);
};

const typeCode = (code) => { for (const d of code) jab(d); };

describe('School keypad refusal animation (NONONO)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('plays NONONO when auto-submit resolves an unrecognised code', async () => {
    const onSubmit = vi.fn().mockResolvedValue({
      resolved: false, sentence: 'Try again.', degraded: false,
    });
    render(<Keypad onSubmit={onSubmit} />);
    typeCode('123456');
    await act(async () => { await vi.advanceTimersByTimeAsync(PAST_SETTLE_MS); });
    expect(onSubmit).toHaveBeenCalledWith('123456');
    // The shake lands first, then the letters turn over one at a time.
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(screen.getByTestId('selfservice-entry')).toHaveAttribute('data-state', 'rejected');
    expect(entryText()).toBe(REJECT_WORD);
  });

  it('plays NONONO for a refusal that carries no reason at all', async () => {
    const onSubmit = vi.fn().mockResolvedValue({ resolved: false, sentence: null });
    render(<Keypad onSubmit={onSubmit} />);
    typeCode('999999');
    await act(async () => { await vi.advanceTimersByTimeAsync(PAST_SETTLE_MS + 1200); });
    expect(entryText()).toBe(REJECT_WORD);
  });

  it('a key held past the click-dedupe window does not cancel the refusal it just earned', async () => {
    // A wall-panel jab is pointerdown-then-click. `useTapFire` swallows the
    // click only within 700ms of its own pointerdown; a child who rests on the
    // last key longer than that produces a SECOND activation, which used to
    // arrive after auto-submit had already cleared the entry and started the
    // refusal.
    const onSubmit = vi.fn().mockResolvedValue({ resolved: false, sentence: 'Try again.' });
    render(<Keypad onSubmit={onSubmit} />);
    typeCode('12345');
    const last = screen.getByRole('button', { name: '6' });
    fireEvent.pointerDown(last);
    // Settle fires, the verdict lands, the refusal starts — all while the
    // finger is still down.
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(entryText()).toContain(REJECT_WORD[0]);
    fireEvent.click(last);          // the release, past the dedupe window
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId('selfservice-entry')).toHaveAttribute('data-state', 'rejected');
  });

  it('a degraded verdict gets words, not the refusal animation', async () => {
    const onSubmit = vi.fn().mockResolvedValue({
      resolved: false, sentence: 'x', degraded: true,
    });
    render(<Keypad onSubmit={onSubmit} message="x" degraded onRetry={vi.fn()} />);
    typeCode('123456');
    await act(async () => { await vi.advanceTimersByTimeAsync(PAST_SETTLE_MS + 1200); });
    expect(screen.getByTestId('selfservice-entry')).toHaveAttribute('data-state', 'entry');
  });
});

describe('School keypad refusal that a child can act on', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows the sentence under the slots, keeps the animation, offers no retry', async () => {
    const sentence = "That sheet is from Sunday. Tap your card for today's.";
    const onSubmit = vi.fn().mockResolvedValue({ resolved: false, sentence, degraded: false });
    render(<Keypad onSubmit={onSubmit} message={sentence} onRetry={vi.fn()} />);
    typeCode('123456');
    await act(async () => { await vi.advanceTimersByTimeAsync(PAST_SETTLE_MS + 1200); });
    expect(entryText()).toBe(REJECT_WORD);
    const line = screen.getByText(sentence, { selector: '.school-selfservice__message' });
    expect(line).not.toHaveClass('is-degraded');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('lets a two-line refusal wrap inside the reserved band', () => {
    expect(styleRule('.school-selfservice__message.is-refusal')).toContain('white-space: normal');
  });
});

describe('School keypad outage layout', () => {
  it('keeps the outage band under the keys, so the code boxes sit on the pad', () => {
    const { container } = render(<Keypad onSubmit={vi.fn()} message="Server is down" degraded onRetry={vi.fn()} />);
    const root = container.querySelector('.school-keypad > .school-activity__content');
    const order = [...root.children].map((el) => el.className.split(' ')[0]);
    expect(order.indexOf('school-keypad__entry-shell')).toBeLessThan(order.indexOf('school-selfservice__pad'));
    expect(order.indexOf('school-selfservice__pad')).toBeLessThan(order.indexOf('school-selfservice__status'));
    // Nothing above the keys changes height, so a fixed band is no longer needed.
    expect(styleRule('.school-selfservice__status')).not.toContain('height: clamp(7.25rem, 15vh, 8rem)');
    expect(styleRule('.school-selfservice__message')).toContain('overflow-wrap: anywhere');
    expect(styleRule('.school-selfservice__retry')).toContain('min-height: 44px');
  });

  // jsdom has no layout, so this pins the RULE: a vertically centred column
  // re-centres when the band under the keys grows (~85px for an outage), and
  // the code boxes and keys jump. Top-anchored, the pad's position cannot
  // depend on anything below it; only "Turn off screen" moves down.
  it('anchors the keypad column at the top of the lock split, so an outage cannot move the keys', () => {
    const rule = styleRule('.school-lock-split > .school-selfservice');
    expect(rule).toContain('align-self: start');
    expect(rule).not.toContain('align-self: center');
  });
});
