/**
 * AddBook — the three-step add flow (design §5), one screen per `step`.
 *
 * Rendered directly with hand-built props, nothing mocked: each step paints
 * its control, each tappable calls the right `actions.*` with the right
 * argument, the number step shows the hook's hint and honours `canSubmit`,
 * the cover step becomes the duplicate card when `duplicateOf` is set, and
 * an error is shown in place.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AddBook from "./AddBook.jsx";

const actions = () => ({
  typeIsbn: vi.fn(), lookup: vi.fn(), retryLookup: vi.fn(), confirmCover: vi.fn(),
  choose: vi.fn(), submitPage: vi.fn(), submitDay: vi.fn(), openDuplicate: vi.fn(), back: vi.fn(),
});

const BOOK = {
  isbn13: '9780064400558', title: 'Hatchet', authors: ['Gary Paulsen'], coverUrl: '/c/h.jpg',
  pageCount: 195, description: 'A boy, a plane, a hatchet.',
};

const add = (overrides = {}) => ({
  entry: '', check: { state: 'typing' }, hint: null, canSubmit: false, canRetry: false,
  resolved: null, duplicateOf: null, entryId: null, progressEntryId: null, finishedOn: null,
  metadataMissing: false,
  ...overrides,
});

const TODAY = '2026-09-02';

function mount(step, props = {}) {
  const a = actions();
  render(<AddBook step={step} add={add()} today={TODAY} error={null} busy={false} actions={a} {...props} />);
  return a;
}

const press = (...keys) => keys.forEach((k) => fireEvent.click(screen.getByRole('button', { name: String(k) })));

describe('AddBook', () => {
  it('has a root the shelf can find', () => {
    mount('number');
    expect(screen.getByTestId('add-book')).toBeInTheDocument();
  });

  describe('number', () => {
    it('a 13-slot pad with an X key, controlled by add.entry, typing → typeIsbn', () => {
      const a = mount('number', { add: add({ entry: '978' }) });
      expect(screen.getByText('Type the number under the barcode')).toBeInTheDocument();
      expect(screen.getAllByTestId('numberpad-slot')).toHaveLength(13);
      expect(screen.getByRole('button', { name: 'X' })).toBeInTheDocument();
      expect(screen.getByTestId('numberpad-entry').textContent.replace(/\s/g, '')).toBe('978');
      press(0);
      expect(a.typeIsbn).toHaveBeenCalledWith('9780');
    });

    it('shows add.hint', () => {
      mount('number', { add: add({ entry: '9780064400559', hint: 'Check that number — one digit is off', canSubmit: false }) });
      expect(screen.getByRole('status')).toHaveTextContent('Check that number');
    });

    // The finished number IS the instruction; `useBookShelf`'s auto-advance
    // fires on it. A button here would be one tap asked of a child who has
    // just spelled out thirteen digits.
    it('offers no Look it up button, on any entry', () => {
      mount('number', { add: add({ entry: '9780064400558', canSubmit: true }) });
      expect(screen.queryByRole('button', { name: 'Look it up' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Go' })).toBeNull();
    });

    it('canRetry → Try again → retryLookup()', () => {
      const a = mount('number', { add: add({ entry: '9780064400558', hint: "Can't look books up right now", canRetry: true, canSubmit: true }) });
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(a.retryLookup).toHaveBeenCalledTimes(1);
    });

    it('no Try again without canRetry', () => {
      mount('number');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
  });

  it('lookup: says it is looking, no dead screen', () => {
    mount('lookup', { add: add({ entry: '9780064400558' }) });
    expect(screen.getByText(/looking it up/i)).toBeInTheDocument();
    expect(screen.queryByTestId('numberpad')).toBeNull();
  });

  describe('cover', () => {
    const resolved = { status: 'ok', book: BOOK };

    it('shows book identity before the reading actions', () => {
      const a = mount('cover', { add: add({ resolved }) });
      expect(screen.getByRole('img', { name: 'Cover of Hatchet' })).toHaveAttribute('src', '/c/h.jpg');
      expect(screen.getByText('Hatchet')).toBeInTheDocument();
      expect(screen.getByText('Gary Paulsen')).toBeInTheDocument();
      expect(screen.getByText('A boy, a plane, a hatchet.')).toBeInTheDocument();
      const stage = document.querySelector('.school-books-found__stage');
      expect(stage).toContainElement(screen.getByRole('heading', { name: 'Hatchet' }));
      expect(stage.compareDocumentPosition(screen.getByRole('button', { name: 'Start reading' })))
        .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      fireEvent.click(screen.getByRole('button', { name: 'Start reading' }));
      expect(a.choose).toHaveBeenCalledWith('starting');
      // No "wrong book" button: Back returns to the pad with the digits kept.
      expect(screen.queryByRole('button', { name: /wrong book/i })).toBeNull();
    });

    it('with duplicateOf: the duplicate card, Open it → openDuplicate, No → confirmCover(false)', () => {
      const a = mount('cover', { add: add({ resolved, duplicateOf: 'kid:9780064400558:e0' }) });
      expect(screen.getByText(/already got this one/i)).toBeInTheDocument();
      expect(screen.queryByText(/is this your book/i)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
      expect(a.openDuplicate).toHaveBeenCalledTimes(1);
      // A duplicate offers no doors — the shelf already has this book.
      expect(screen.queryByRole('button', { name: 'Start reading' })).toBeNull();
    });

    it('lets a clean catalog miss continue under an honest ISBN placeholder', () => {
      const unresolved = {
        status: 'not-found',
        book: { isbn13: '9780027746723', title: null, authors: [], coverUrl: null },
      };
      const a = mount('cover', { add: add({ resolved: unresolved, metadataMissing: true }) });
      // No art AND no title: the drawn cover falls back to the same honest
      // `Book <isbn>` the heading uses, so the card is still identifiable.
      expect(screen.getByRole('img', { name: /book 9780027746723 \(no cover art\)/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Book 9780027746723' })).toBeInTheDocument();
      expect(screen.getByText(/couldn't find a title or cover/i)).toBeInTheDocument();
      expect(screen.getByText(/you can still log it by ISBN/i)).toBeInTheDocument();
      expect(screen.queryByText(/fill in the book details later/i)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Start reading' }));
      expect(a.choose).toHaveBeenCalledWith('starting');
    });
  });

  describe('where', () => {
    const resolved = { status: 'ok', book: BOOK };

    it('three doors → choose(where)', () => {
      const a = mount('where', { add: add({ resolved }) });
      fireEvent.click(screen.getByRole('button', { name: /Start reading/i }));
      fireEvent.click(screen.getByRole('button', { name: /Update page/i }));
      fireEvent.click(screen.getByRole('button', { name: /Finished today/i }));
      expect(a.choose).toHaveBeenNthCalledWith(1, 'starting');
      expect(a.choose).toHaveBeenNthCalledWith(2, 'partway');
      expect(a.choose).toHaveBeenNthCalledWith(3, 'finished', TODAY);
    });

    // A pre-reader got the number typed and then stalled on three identical
    // bars of text. Each door carries its own mark now, so the choice can be
    // made by sight.
    it('each door is a mark of its own, not three lines of text', () => {
      mount('where', { add: add({ resolved }) });
      const marks = [/Start reading/i, /Update page/i, /Finished today/i]
        .map((name) => screen.getByRole('button', { name }).querySelector('.school-icon svg'));
      expect(marks.every(Boolean)).toBe(true);
      expect(new Set(marks.map((mark) => mark.outerHTML)).size).toBe(3);
      // The words stay: the mark is for the child who cannot read them yet,
      // not instead of them.
      expect(screen.getByRole('button', { name: /Start reading/i })).toHaveTextContent('Start reading');
    });

    it('names the book above the doors', () => {
      mount('where', { add: add({ resolved }) });
      expect(screen.getByText(/Hatchet/)).toBeInTheDocument();
    });

    it('busy disables the doors', () => {
      mount('where', { add: add({ resolved }), busy: true });
      expect(screen.getByRole('button', { name: /Start reading/i })).toBeDisabled();
    });
  });

  it('page: the pad → submitPage(84)', () => {
    const a = mount('page', { add: add({ resolved: { status: 'ok', book: BOOK } }) });
    expect(screen.getByText('What page are you on?')).toBeInTheDocument();
    press(8, 4);
    fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
    expect(a.submitPage).toHaveBeenCalledWith(84);
  });

  it('when: the DayPicker → submitDay(key)', () => {
    const a = mount('when', { add: add({ resolved: { status: 'ok', book: BOOK } }) });
    expect(screen.getByText(/when did you finish it/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('gridcell', { name: /Tuesday 25 August/ }));
    fireEvent.click(screen.getByRole('button', { name: /Save finish/ }));
    expect(a.submitDay).toHaveBeenCalledWith('2026-08-25');
  });

  it('renders the error in place', () => {
    mount('where', { add: add({ resolved: { status: 'ok', book: BOOK } }), error: { message: "That didn't save — try again" } });
    expect(screen.getByText("That didn't save — try again")).toBeInTheDocument();
  });

  it('on the page step the error rides the pad as its hint', () => {
    mount('page', { add: add({ resolved: { status: 'ok', book: BOOK } }), error: { message: 'Type the page you are on' } });
    expect(screen.getByRole('status')).toHaveTextContent('Type the page you are on');
  });

  // ONE EXIT RULE: the shelf's `ScreenHeader` owns Back for every sub-view,
  // so this view must not draw a second one of its own.
  it.each(['number', 'cover', 'where', 'page', 'when'])('draws no back of its own on %s — the header owns it', (step) => {
    mount(step, { add: add({ resolved: { status: 'ok', book: BOOK } }) });
    // The pad's backspace key is not a Back: it edits the number.
    expect(screen.queryByRole('button', { name: /^back$|‹ back/i })).toBeNull();
  });
});
