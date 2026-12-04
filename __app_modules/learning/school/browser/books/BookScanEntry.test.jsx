import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
const h = vi.hoisted(() => ({ pending: vi.fn(), claim: vi.fn(), dismiss: vi.fn(), event: null, reconnect: null }));
vi.mock("../schoolApi.js", () => ({ schoolApi: { bookScans: { pending: (...a) => h.pending(...a), claim: (...a) => h.claim(...a), dismiss: (...a) => h.dismiss(...a) } } }));
vi.mock("../../../../../frontend/src/hooks/useWebSocket.js", () => ({ useWebSocketSubscription: (_topic, cb) => { h.event = cb; } }));
vi.mock("../../../../../frontend/src/services/WebSocketService.js", () => ({ wsService: { onStatusChange: cb => { h.reconnect = cb; return () => {}; } } }));
vi.mock("../schoolLog.js", () => ({ schoolLog: { bookShelf: vi.fn(), bookShelfError: vi.fn() } }));
vi.mock("../../../../../frontend/src/lib/identity/ProfileAvatar.jsx", () => ({ default: () => <span>avatar</span> }));
import BookScanEntry from "./BookScanEntry.jsx";
const intent = { id: 'scan1', screenId: 'portal', isbn13: '9780064400558', status: 'ready', book: { title: 'Hatchet' }, expiresAt: new Date(Date.now() + 300000).toISOString() };
const props = { screenId: 'portal', safe: true, roster: [{ id: 'child', name: 'Child' }], onLaunch: vi.fn() };
beforeEach(() => { vi.clearAllMocks(); h.pending.mockResolvedValue({ ok: true, data: { intent } }); h.dismiss.mockResolvedValue({ ok: true }); h.claim.mockResolvedValue({ ok: true, data: { intentId: intent.id, launchTarget: { learnerId: 'child', bookGrant: 'returned-grant' }, bookEntry: { isbn13: intent.isbn13, book: intent.book } } }); });
describe('BookScanEntry real hook', () => {
  it('reads on mount/reconnect, ignores other targets and passes returned authority after avatar selection', async () => {
    render(<BookScanEntry {...props} />); await act(async () => {});
    expect(screen.getByRole('dialog', { name: 'This book was just scanned' })).toBeTruthy();
    // The drawn cover sets the title AS the art, so the title appears twice
    // on a coverless book; the heading is the one this is about.
    expect(screen.getByRole('heading', { name: 'Hatchet' })).toBeTruthy();
    const count = h.pending.mock.calls.length;
    act(() => h.event({ type: 'school.book-scan', screenId: 'elsewhere' })); expect(h.pending).toHaveBeenCalledTimes(count);
    await act(async () => h.reconnect({ connected: true })); expect(h.pending.mock.calls.length).toBeGreaterThan(count);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Child' })));
    expect(h.claim).toHaveBeenCalledWith('scan1', { screenId: 'portal', learnerId: 'child' });
    expect(props.onLaunch).toHaveBeenCalledWith(expect.objectContaining({ bookGrant: 'returned-grant', bookEntry: expect.objectContaining({ intentId: 'scan1' }) }), 'child');
  });
  it.each(['quiz', 'book draft', 'save', 'keypad digits', 'launch card'])('defers during %s and offers when idle', async () => {
    const r = render(<BookScanEntry {...props} safe={false} onOpen={vi.fn()} />); await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.getByTestId('book-scan-offer')).toBeTruthy();
    expect(h.claim).not.toHaveBeenCalled(); r.rerender(<BookScanEntry {...props} safe />); await act(async () => {});
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  // The deferred card used to be one dead sentence: no way in, no way out, and
  // `claim` refusing while unsafe. The only recovery was to rescan the book.
  it('offers the book by name while busy, and Open it clears the panel rather than claiming', async () => {
    const onOpen = vi.fn();
    render(<BookScanEntry {...props} safe={false} onOpen={onOpen} />); await act(async () => {});
    expect(screen.getByText('Hatchet was scanned')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    // Nothing is claimed here: clearing the panel makes `safe` true and the
    // dialog asks who is reading, so that question has one home.
    expect(h.claim).not.toHaveBeenCalled();
    expect(props.onLaunch).not.toHaveBeenCalled();
  });

  it('asks once before leaving a graded run, and opens on the second tap', async () => {
    const onOpen = vi.fn();
    render(<BookScanEntry {...props} safe={false} onOpen={onOpen} confirmExit />); await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByText(/answers so far won/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Leave quiz and open book' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('retires the intent from the corner card too', async () => {
    render(<BookScanEntry {...props} safe={false} onOpen={vi.fn()} />); await act(async () => {});
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dismiss' })));
    expect(h.dismiss).toHaveBeenCalledWith('scan1', { screenId: 'portal' });
    expect(screen.queryByTestId('book-scan-offer')).toBeNull();
  });

  it('says the book arrived but offers no button when there is no way to clear the panel', async () => {
    render(<BookScanEntry {...props} safe={false} />); await act(async () => {});
    expect(screen.getByText('Book scanned — open when ready')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open it' })).toBeNull();
  });
  it('ignores replay after dismissal and stale claims when active work starts', async () => {
    let finish; h.claim.mockImplementation(() => new Promise(r => { finish = r; }));
    const r = render(<BookScanEntry {...props} />); await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Child' }));
    r.rerender(<BookScanEntry {...props} safe={false} />);
    await act(async () => finish({ ok: true, data: { intentId: intent.id, launchTarget: { bookGrant: 'stale' }, bookEntry: {} } }));
    expect(props.onLaunch).not.toHaveBeenCalled();
    r.rerender(<BookScanEntry {...props} safe />); await act(async () => {});
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dismiss' })));
    await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('does not read or preview in ordinary School tabs', async () => {
    render(<BookScanEntry {...props} screenId="browser" />); await act(async () => {});
    expect(h.pending).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog')).toBeNull();
  });
});

it('uses the shared clean book title and author presentation in the scan preview', async () => {
  h.pending.mockResolvedValue({ ok: true, data: { intent: { ...intent, book: { title: '<b>Hatchet</b> [electronic resource]', authors: ['Paulsen, Gary'] } } } });
  render(<BookScanEntry {...props} />); await act(async () => {});
  expect(screen.getByRole('heading', { name: 'Hatchet' })).toBeTruthy();
  expect(screen.getByText('Gary Paulsen')).toBeTruthy();
  expect(screen.queryByText(/electronic resource/)).toBeNull();
});

describe('BookScanEntry — a scan while a child\'s shelf is open (2026-09-30)', () => {
  it('claims it for that child at once — no corner card, no "who is reading"', async () => {
    const onLaunch = vi.fn();
    render(<BookScanEntry {...props} safe={false} onOpen={vi.fn()} scopeLearnerId="child" onLaunch={onLaunch} />); await act(async () => {});
    expect(h.claim).toHaveBeenCalledWith('scan1', { screenId: 'portal', learnerId: 'child' });
    expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({ bookGrant: 'returned-grant', bookEntry: expect.objectContaining({ intentId: 'scan1' }) }), 'child');
    expect(screen.queryByTestId('book-scan-offer')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits for the lookup to finish before claiming, and draws nothing meanwhile', async () => {
    h.pending.mockResolvedValue({ ok: true, data: { intent: { ...intent, status: 'loading' } } });
    render(<BookScanEntry {...props} safe={false} scopeLearnerId="child" />); await act(async () => {});
    expect(h.claim).not.toHaveBeenCalled();
    expect(screen.queryByTestId('book-scan-offer')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('claims once, not again on the next poll or socket message', async () => {
    render(<BookScanEntry {...props} safe={false} scopeLearnerId="child" />); await act(async () => {});
    await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
    expect(h.claim).toHaveBeenCalledTimes(1);
  });

  it('says so when the scoped claim fails, instead of asking who is reading', async () => {
    h.claim.mockResolvedValue({ ok: false, status: 409, data: { error: { message: 'That scan was already opened.' } } });
    render(<BookScanEntry {...props} safe={false} scopeLearnerId="child" />); await act(async () => {});
    expect(screen.getByText('That scan was already opened.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

it('leaves unscoped scans to the pile when the pile is mounted', async () => {
  const { container } = render(<BookScanEntry {...props} pile />); await act(async () => {});
  expect(container.innerHTML).toBe('');
  expect(h.claim).not.toHaveBeenCalled();
});

it('a scan already waiting when a shelf opens is not claimed for that shelf', async () => {
  const r = render(<BookScanEntry {...props} safe={false} pile />); await act(async () => {});
  r.rerender(<BookScanEntry {...props} safe={false} pile scopeLearnerId="child" />); await act(async () => {});
  expect(h.claim).not.toHaveBeenCalled();
  const next = { ...intent, id: 'scan2' };
  h.pending.mockResolvedValue({ ok: true, data: { intent: next } });
  await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
  expect(h.claim).toHaveBeenCalledWith('scan2', { screenId: 'portal', learnerId: 'child' });
});

// 2026-11-05: four books scanned in ~7s; the second and fourth arrived while
// the shelf was on its cover step (not scan-ready, so scope dropped to null)
// and were marked "already waiting when the shelf opened" when scope came back.
describe('BookScanEntry — scans while an open shelf is not scan-ready (2026-11-05)', () => {
  const second = { ...intent, id: 'scan2', isbn13: '9780064401517' };
  it('claims a scan that arrived while the shelf was busy, once it is ready again', async () => {
    const onLaunch = vi.fn();
    const r = render(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" onLaunch={onLaunch} />); await act(async () => {});
    expect(h.claim).toHaveBeenCalledWith('scan1', { screenId: 'portal', learnerId: 'child' });
    // The shelf moves to its cover step: still open, not asking for a barcode.
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} onLaunch={onLaunch} />); await act(async () => {});
    h.pending.mockResolvedValue({ ok: true, data: { intent: second } });
    h.claim.mockResolvedValue({ ok: true, data: { intentId: 'scan2', launchTarget: { learnerId: 'child', bookGrant: 'g2' }, bookEntry: { isbn13: second.isbn13, book: second.book } } });
    await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
    expect(h.claim).toHaveBeenCalledTimes(1);
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" onLaunch={onLaunch} />); await act(async () => {});
    expect(h.claim).toHaveBeenLastCalledWith('scan2', { screenId: 'portal', learnerId: 'child' });
    expect(onLaunch).toHaveBeenLastCalledWith(expect.objectContaining({ bookEntry: expect.objectContaining({ intentId: 'scan2' }) }), 'child');
  });

  it('still leaves a scan that was waiting when the shelf FIRST opened to the pile, across ready toggles', async () => {
    const r = render(<BookScanEntry {...props} safe={false} pile />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" />); await act(async () => {});
    expect(h.claim).not.toHaveBeenCalled();
  });

  it('delivers a claim that lands after the shelf stopped being scan-ready, while it is still open', async () => {
    let finish; h.claim.mockImplementation(() => new Promise(res => { finish = res; }));
    const onLaunch = vi.fn();
    const r = render(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" onLaunch={onLaunch} />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} onLaunch={onLaunch} />);
    await act(async () => finish({ ok: true, data: { intentId: 'scan1', launchTarget: { learnerId: 'child', bookGrant: 'g' }, bookEntry: { isbn13: intent.isbn13 } } }));
    expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({ bookEntry: expect.objectContaining({ intentId: 'scan1' }) }), 'child');
  });

  // Fix round 1: the shelf is not scan-ready behind a fresh receipt, so a scan
  // then stays pending; a close inside the hold leaves it to the pile.
  it('a scan during the receipt hold stays pending through a close', async () => {
    const r = render(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId={null} scopeLearnerId={null} />); await act(async () => {});
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.dismiss).not.toHaveBeenCalled();
  });
});


// Book-scan experience task 3: the open shelf says "Got it" the moment a scan
// it will claim lands, before the claim resolves.
describe('BookScanEntry — tells the open shelf a scan is on its way', () => {
  const fresh = { ...intent, id: 'scan9', status: 'loading', receivedAt: '2026-11-05T20:00:00.000Z' };
  it('reports the scan while it is looked up and claimed, then clears it once handed over with its receive time', async () => {
    const onShelfScan = vi.fn();
    const onLaunch = vi.fn();
    h.pending.mockResolvedValue({ ok: true, data: { intent: null } });
    const r = render(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" onLaunch={onLaunch} onShelfScan={onShelfScan} />); await act(async () => {});
    expect(onShelfScan).not.toHaveBeenCalledWith(expect.objectContaining({ intentId: expect.anything() }));
    let finish; h.claim.mockImplementation(() => new Promise(res => { finish = res; }));
    h.pending.mockResolvedValue({ ok: true, data: { intent: fresh } });
    await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
    expect(onShelfScan).toHaveBeenLastCalledWith({ intentId: 'scan9', receivedAt: fresh.receivedAt, screenId: 'portal' });
    h.pending.mockResolvedValue({ ok: true, data: { intent: { ...fresh, status: 'ready' } } });
    await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
    expect(h.claim).toHaveBeenCalledWith('scan9', { screenId: 'portal', learnerId: 'child' });
    expect(onShelfScan).toHaveBeenLastCalledWith({ intentId: 'scan9', receivedAt: fresh.receivedAt, screenId: 'portal' });
    h.pending.mockResolvedValue({ ok: true, data: { intent: null } });
    await act(async () => finish({ ok: true, data: { intentId: 'scan9', launchTarget: { learnerId: 'child', bookGrant: 'g' }, bookEntry: { isbn13: intent.isbn13 } } }));
    expect(onShelfScan).toHaveBeenLastCalledWith(null);
    expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({ bookEntry: expect.objectContaining({ intentId: 'scan9', receivedAt: fresh.receivedAt, screenId: 'portal' }) }), 'child');
    r.unmount();
  });

  it('says nothing for a scan that was already waiting when the shelf opened', async () => {
    const onShelfScan = vi.fn();
    const r = render(<BookScanEntry {...props} safe={false} pile onShelfScan={onShelfScan} />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} onShelfScan={onShelfScan} />); await act(async () => {});
    r.rerender(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId="child" onShelfScan={onShelfScan} />); await act(async () => {});
    expect(onShelfScan).not.toHaveBeenCalledWith(expect.objectContaining({ intentId: expect.anything() }));
  });

  it('a scan mid-step (shelf open, not scan-ready) is waiting, not acknowledged', async () => {
    const onShelfScan = vi.fn();
    h.pending.mockResolvedValue({ ok: true, data: { intent: null } });
    render(<BookScanEntry {...props} safe={false} pile shelfLearnerId="child" scopeLearnerId={null} onShelfScan={onShelfScan} />); await act(async () => {});
    h.pending.mockResolvedValue({ ok: true, data: { intent: fresh } });
    await act(async () => h.event({ type: 'school.book-scan', screenId: 'portal' }));
    expect(onShelfScan).not.toHaveBeenCalledWith(expect.objectContaining({ intentId: expect.anything() }));
  });
});
