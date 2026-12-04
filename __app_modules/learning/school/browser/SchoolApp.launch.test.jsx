import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import SchoolApp from "./SchoolApp.jsx";
import { schoolApi } from "./schoolApi.js";
import { HmacSchoolBookGrantIssuer } from "../server/adapters/actions/HmacSchoolBookGrantIssuer.mjs";
import { HmacSchoolGratitudeGrantIssuer } from '../server/adapters/actions/HmacSchoolGratitudeGrantIssuer.mjs';
import { createSchoolGratitudeRouter } from '../server/api/schoolGratitude.mjs';
import { DEFAULT_IDLE_TIMEOUT_SECONDS } from "./selfService/useSelfService.js";

// Capture the WS subscribers, KEYED BY TOPIC, so these tests can push
// `school.launch` messages straight through the REAL useSchoolLaunch hook and
// SchoolApp's real onPortalLaunch routing (pattern: useSchoolLaunch.test.jsx /
// useKioskLaunchCommand.test.js). SchoolApp mounts more than one
// useWebSocketSubscription now (school.launch AND the Slice D scan ceremony's
// `omr` topic) — a single flat slot would let the second subscriber silently
// clobber the first's callback.
// A LIST per topic, not one slot: two hooks now subscribe to `school`
// (useSchoolLaunch, and the scan ceremony for `piano-lesson-complete`), so a
// single slot let the second registration replace the first and launches
// stopped landing. The real `wsService.subscribe` keys every subscription
// separately (`sub_${id}`) and fans out to all, so a list is the accurate
// model. `h.byTopic[topic]` stays callable and fans out, keeping call sites
// unchanged; callbacks dedupe by identity because both hooks memoize theirs.
const h = vi.hoisted(() => ({ byTopic: {}, subs: {} }));
vi.mock("../../../../frontend/src/hooks/useWebSocket.js", () => ({
  useWebSocketSubscription: (topic, cb) => {
    const list = (h.subs[topic] ||= []);
    if (!list.includes(cb)) list.push(cb);
    h.byTopic[topic] = (payload) => list.forEach((fn) => fn(payload));
  },
}));

// Spy on the schoolLog facade so the not-found/program-unavailable warn paths
// are directly observable, not just inferred from "nothing happened".
const bankLogMock = vi.fn();
const bookShelfLogMock = vi.fn();
const selfServiceErrorMock = vi.fn();
vi.mock("./schoolLog.js", () => ({
  schoolLog: {
    profile: vi.fn(), session: vi.fn(), answer: vi.fn(), answerError: vi.fn(),
    bank: (...a) => bankLogMock(...a),
    nav: vi.fn(), home: vi.fn(), materials: vi.fn(), materialsError: vi.fn(),
    print: vi.fn(), typing: vi.fn(), player: vi.fn(), surface: vi.fn(),
    feedback: vi.fn(), feedbackError: vi.fn(), standing: vi.fn(), standingError: vi.fn(),
    scan: vi.fn(),
    bookShelf: (...a) => bookShelfLogMock(...a), bookShelfError: vi.fn(),
    selfService: vi.fn(), selfServiceDebug: vi.fn(), selfServiceError: (...a) => selfServiceErrorMock(...a),
  },
}));

const banksMock = vi.fn();
const companionProgressMock = vi.fn();
const materialsMock = vi.fn();
const materialUnitsMock = vi.fn();
const unitProgressMock = vi.fn();
vi.mock("./schoolApi.js", () => {const endpoints = {
  schoolApi: {
    bookScans: {
      pending: vi.fn(async () => ({
        ok: true,
        data: {
          intent: null
        }
      })),
      claim: vi.fn(),
      dismiss: vi.fn(),
      open: vi.fn(),
      pile: vi.fn(async () => ({
        ok: true,
        data: {
          pile: {
            screenId: 'portal',
            cards: [],
            reader: null,
            live: false,
            quietGapMs: 120000,
            lastScanAt: null
          }
        }
      })),
      filePile: vi.fn(),
      moveCard: vi.fn(),
      removeCard: vi.fn()
    },
    roster: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: [{
        id: 'kid1',
        name: 'Alpha',
        birthyear: 2016
      }]
    })),
    banks: (...a) => banksMock(...a),
    bank: vi.fn(async id => ({
      ok: true,
      status: 200,
      data: {
        id,
        title: 'Caps',
        audience: 'assigned',
        items: [{
          id: 'q1',
          type: 'multiple_choice',
          prompt: 'WA?',
          answer: 'Olympia',
          choices: ['Seattle', 'Olympia']
        }]
      }
    })),
    openSession: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        sessionId: 'ses_1'
      }
    })),
    answer: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        correct: true,
        expected: 'Olympia',
        attemptId: 'att_1'
      }
    })),
    materials: (...a) => materialsMock(...a),
    materialUnits: (...a) => materialUnitsMock(...a),
    unitProgress: (...a) => unitProgressMock(...a),
    quizRequests: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: []
    })),
    requestQuiz: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        requested: true,
        duplicate: false
      }
    })),
    report: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        learners: [{
          id: 'kid1',
          name: 'Alpha',
          reports: []
        }]
      }
    })),
    results: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: []
    })),
    materialProgress: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: []
    })),
    surfaceProfile: vi.fn(async () => ({
      ok: false,
      status: 404,
      data: {
        error: 'surface-profile-unresolved'
      }
    })),
    certification: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: []
    })),
    // Feedback delivery + kid-visible standing (Task 9) — the student panel
    // fetches these unconditionally once a learner is claimed.
    periods: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: []
    })),
    reportCard: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: null
    })),
    reviewLearner: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: []
    })),
    // Today's dry-run plan (debt W7a) — the student panel fetches this
    // unconditionally once a learner is claimed.
    agendaPreview: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        sections: []
      }
    })),
    companionProgress: (...a) => companionProgressMock(...a),
    // The locked wall panel: keypad resolve/act, and what the status board
    // beside it asks for.
    selfServiceResolve: (...a) => resolveMock(...a),
    selfServiceAct: (...a) => actMock(...a),
    selfServiceMountAck: vi.fn(async () => ({ ok: true, data: { ok: true } })),
    selfServicePrinterStatus: vi.fn(async () => ({ ok: false, status: 404, data: null })),
    wallet: vi.fn(async () => ({ ok: false, status: 503, data: null })),
    earningsRoster: (...a) => earningsRosterMock(...a),
    earningsPreview: vi.fn(async learnerId => ({
      ok: true,
      data: {
        learnerId,
        totals: {
          silver: 24
        },
        lines: []
      }
    })),
    gems: vi.fn(async () => ({
      ok: true,
      data: {
        mode: 'live',
        learners: [{
          learnerId: 'kid1',
          name: 'Alpha'
        }],
        categories: [],
        cells: {}
      }
    })),
    teacherDay: vi.fn(async () => ({
      ok: true,
      status: 200,
      data: {
        learners: []
      }
    })),
    directLaunch: (...a) => directLaunchMock(...a),
    // The coin bank door and screen (economy slice 1, C3), and the strip.
    bankOpen: (...a) => bankOpenMock(...a),
    economyBank: (...a) => economyBankMock(...a),
    nextItem: vi.fn(async () => ({
      ok: false,
      status: 404,
      data: null
    })),
    // The live FSRS flashcards mount; a /test door must never reach it.
    flashcardAssessment: vi.fn(async () => ({ok:true,status:200,data:{bank:null}})),
    flashcardDeck: vi.fn(async () => ({
      ok: false,
      status: 404,
      data: null
    }))
  }
}; return {...endpoints, createSchoolApi: () => endpoints.schoolApi};});
const directLaunchMock = vi.fn();
const bankOpenMock = vi.fn();
// What prices the board's coin cell, the door to a kid's bank. A wide window
// so the figure is "this week" whatever the clock says.
const earningsRosterMock = vi.fn(async () => ({ ok: false, status: 0, data: null }));
const pricedKid1 = () => ({ ok: true, status: 200, data: {
  windows: { school: { from: '2000-01-01', to: '2999-12-31' } },
  learners: [{ learnerId: 'kid1', totals: { silver: 4, gems: 0 }, pending: { silver: 0, gems: 0 }, lines: [{ status: 'earned' }], windows: { school: { from: '2000-01-01', to: '2999-12-31' } } }],
} });
const economyBankMock = vi.fn(async () => ({ ok: false, status: 503, data: null }));
const resolveMock = vi.fn();
const actMock = vi.fn();

const coursesMock = vi.fn();
const dayMock = vi.fn();
vi.mock("./Programs/SentenceLadder/languageApi.js", () => { const endpoints = {
  languageApi: {
    courses: (...a) => coursesMock(...a),
    day: (...a) => dayMock(...a),
    previewDay: vi.fn(async () => ({ ok: true, status: 200, data: null })),
    log: vi.fn(), roll: vi.fn(), pacing: vi.fn(), history: vi.fn(), recording: vi.fn(),
    audioUrl: () => '', recordingUrl: () => '',
  },
}; return {...endpoints, createLanguageApi: () => endpoints.languageApi}; });

vi.mock("../../../../__capabilities/playback/browser/player/Player.jsx", () => ({
  default: ({ play }) => <div data-testid="player-stub">Player: {play?.contentId ?? 'none'}</div>,
}));

// The reading shelf (book-shelf UI design §2) is stubbed to the shape SchoolApp
// depends on — its root class, its heading — and records the props it was
// handed, so the mount contract is asserted here without the real hook's
// fetches. The cube runner is stubbed likewise so "the shelf, not the cube"
// is a direct observation rather than an absence.
const bookShelfProps = vi.fn();
const bookShelfMounts = vi.fn();
vi.mock("./books/BookShelf.jsx", async () => {
  const { useEffect } = await import('react');
  return {
    default: (props) => {
      bookShelfProps(props);
      useEffect(() => { bookShelfMounts(); }, []);
      return <section className="school-books"><h2>Reading</h2></section>;
    },
  };
});
vi.mock("./Programs/RubiksCube/RubiksCubeProgram.jsx", () => ({
  default: () => <div data-testid="cube-stub">cube</div>,
}));
const cardLadderProps = vi.fn();
vi.mock("./Programs/Flashcards/CardLadder/CardLadderProgram.jsx", () => ({
  default: (props) => { cardLadderProps(props); return <div data-testid="card-ladder-stub">card ladder</div>; },
}));

// `onPortalLaunch` RETURNS whether it mounted, and the keypad keeps its card
// up on `false`. The WS path above drops that boolean, so the real hook is
// wrapped (not replaced) to hand the test the same `claim`/`onLaunch` pair
// SchoolApp registers, for calling directly where the answer matters.
const launchHook = vi.hoisted(() => ({ claim: null, onLaunch: null }));
vi.mock("./useSchoolLaunch.js", async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    useSchoolLaunch: (args) => {
      launchHook.claim = args.claim;
      launchHook.onLaunch = args.onLaunch;
      return mod.useSchoolLaunch(args);
    },
  };
});

const { configureLoggerMock } = vi.hoisted(() => ({ configureLoggerMock: vi.fn() }));
vi.mock("../../../../frontend/src/lib/logging/Logger.js", async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, configure: (...a) => { configureLoggerMock(...a); return mod.configure(...a); } };
});

const EMPTY_CATALOG = { ok: true, status: 200, data: { sections: [], materials: [] } };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.byTopic = {};
  h.subs = {};
  bankLogMock.mockClear();
  bookShelfLogMock.mockClear();
  selfServiceErrorMock.mockClear();
  resolveMock.mockReset();
  actMock.mockReset();
  schoolApi.teacherDay.mockReset().mockResolvedValue({ ok: true, data: { studyDay: '2026-09-07', learners: [] } });
  bookShelfProps.mockClear();
  bookShelfMounts.mockClear();
  // The pile's mocks carry state between tests unless reset here.
  schoolApi.bookScans.pile.mockReset().mockResolvedValue({ ok: true, data: { pile: { screenId: 'portal', cards: [], reader: null, live: false, quietGapMs: 120000, lastScanAt: null } } });
  for (const name of ['filePile', 'moveCard', 'removeCard', 'open', 'claim', 'dismiss']) schoolApi.bookScans[name].mockReset();
  schoolApi.bookScans.pending.mockReset().mockResolvedValue({ ok: true, data: { intent: null } });
  launchHook.claim = null;
  launchHook.onLaunch = null;
  banksMock.mockReset().mockResolvedValue({
    ok: true, status: 200,
    data: [{ id: 'caps', title: 'Caps', audience: 'assigned', subject: null, itemCount: 1 }],
  });
  companionProgressMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: null });
  materialsMock.mockReset().mockResolvedValue(EMPTY_CATALOG);
  materialUnitsMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: { material: {}, units: [] } });
  coursesMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: [] });
  directLaunchMock.mockReset().mockResolvedValue({ ok: false, status: 404, data: null });
  configureLoggerMock.mockClear();
  dayMock.mockReset().mockResolvedValue({
    ok: true, status: 200,
    data: {
      corpus: { id: 'glossika-korean', label: 'Glossika Korean', languages: { source: 'EN', target: 'KR' }, size: 3000 },
      day: 1, dailyLimit: 5, chain: [], queue: [], summary: { total: 0, done: 0, byRung: {} },
      rollover: { roll: false, reason: 'queue-incomplete' },
    },
  });
});

// Deliver a `school.launch` message the way the backend broadcasts it: the
// full payload the WS layer hands every subscribed filter, `topic` included.
const deliverLaunch = (learnerId, target) => h.byTopic.school({ topic: 'school', type: 'school.launch', learnerId, target });

// `banks` loads via its own un-awaited `schoolApi.banks()` fetch — a separate
// promise from the materials/courses `Promise.all` that gates the subject
// wall's render. Firing a bank-targeted launch before it resolves means
// `onPortalLaunch`'s `banks.find` correctly (but flakily, from the test's
// point of view) sees an empty list and answers not-found. Opening the
// Library and waiting for a bank tile to appear is a deterministic proof
// that `banks` state has actually landed.
async function openLibraryAndWaitForBanks() {
  fireEvent.click(await screen.findByRole('button', { name: /library/i }));
  await screen.findByText('Caps');
}

describe('SchoolApp — Portal launch subscription (school.launch)', () => {
  it('a learner-scoped Sentence Ladder launch mounts the assigned corpus', async () => {
    coursesMock.mockResolvedValue({
      ok: true, status: 200,
      data: [{ id: 'glossika-korean', label: 'Glossika Korean', languages: { source: 'EN', target: 'KR' }, size: 3000 }],
    });
    render(<SchoolApp clear={() => {}} mode="open" />);
    await waitFor(() => expect(coursesMock).toHaveBeenCalled());

    deliverLaunch('kid1', {
      kind: 'program', program: 'sentence-ladder', corpusId: 'glossika-korean', studyGrant: 'signed-grant',
    });

    // The SentenceLadderProgram runner mounted for the learner's one loaded course
    // and fetched today's day (Day 1 is its own rendered header, not a stub).
    expect(await screen.findByText('Day 1')).toBeInTheDocument();
    await waitFor(() => expect(dayMock).toHaveBeenCalledWith(
      'kid1', 'glossika-korean', expect.anything(), 'signed-grant', expect.anything(),
    ));
    // Claimed via the launch, not the picker: no dialog ever appeared.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // The ladder hides the locked panel's Done overlay because it carries its own
  // exit — so a lapse that only dropped the launch left `section` set over an
  // empty panel: no ladder, no keypad, no control at all, on a kiosk with no
  // address bar. The shelf's identical dead end was found and fixed; this one
  // sat one condition away from it in the same expression.
  it('an identity lapse with the ladder up returns the panel to the keypad, never a blank wall', async () => {
    // Mounted through the code-free door rather than a broadcast, deliberately:
    // the door's effect waits for the catalogue itself (`status === 'ready' &&
    // catalogLoaded`), while a `school.launch` delivered before `courses` has
    // landed is correctly refused and never retried. That race belongs to the
    // launch tests above; this test is about what happens ten minutes later.
    const oldUrl = window.location.pathname;
    window.history.replaceState({}, '', '/school/go/kid1/sentence-ladder/glossika-korean');
    coursesMock.mockResolvedValue({
      ok: true, status: 200,
      data: [{ id: 'glossika-korean', label: 'Glossika Korean', languages: { source: 'EN', target: 'KR' }, size: 3000 }],
    });
    directLaunchMock.mockResolvedValue({
      ok: true,
      status: 200,
      data: { target: { kind: 'program', program: 'sentence-ladder', corpusId: 'glossika-korean', studyGrant: 'signed-grant' } },
    });
    try {
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByText('Day 1', undefined, { timeout: 5000 })).toBeInTheDocument();

    // The 10-minute lapse is judged on the NEXT input after the gap
    // (useIdleGap), so: the clock jumps, then one touch.
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
      try {
        await act(async () => { fireEvent.pointerDown(window); });
      } finally {
        clock.mockRestore();
      }

      expect(screen.queryByText('Day 1')).toBeNull();
      expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('a launch for an unavailable corpus does nothing (no crash, no navigation)', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />); // coursesMock default: []
    await screen.findByText('Civilization');

    deliverLaunch('kid1', { kind: 'program', program: 'sentence-ladder', corpusId: 'missing', studyGrant: 'signed-grant' });

    await waitFor(() => expect(bankLogMock).toHaveBeenCalledWith('program-unavailable', { program: 'sentence-ladder' }));
    expect(dayMock).not.toHaveBeenCalled();
    // Still home: the subject wall, not a runner.
    expect(screen.getByText('Civilization')).toBeInTheDocument();
  });

  it('does not mount Sentence Ladder when a broadcast has no scoped grant', async () => {
    coursesMock.mockResolvedValue({
      ok: true, status: 200,
      data: [{ id: 'glossika-korean', label: 'Korean', languages: { source: 'EN', target: 'KR' }, size: 10 }],
    });
    render(<SchoolApp clear={() => {}} mode="open" />);
    await waitFor(() => expect(coursesMock).toHaveBeenCalled());
    deliverLaunch('kid1', { kind: 'program', program: 'sentence-ladder', corpusId: 'glossika-korean' });
    await waitFor(() => expect(bankLogMock).toHaveBeenCalledWith('program-unavailable', { program: 'sentence-ladder' }));
    expect(dayMock).not.toHaveBeenCalled();
  });

  it('bank launch for a known bank opens the quiz runner directly, bypassing the picker', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await openLibraryAndWaitForBanks();

    deliverLaunch('kid1', { kind: 'bank', bankId: 'caps', unitId: 'u1', sessionId: 'ses_1' });

    expect(await screen.findByText('WA?')).toBeInTheDocument(); // QuizRunner's question
    // The picker-gated path (`onLaunch`) never ran: no ProfilePicker dialog.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // The companion descriptor's LAST HOP. `participation` rides the backend
  // handler's `open()` effect all the way to here, and the player reads it for
  // two things: the required-companion clamp, and whether to ask the server for
  // the gate at all. Dropping it on this hop is invisible in every other test —
  // the read-along still mounts and still plays — so it is pinned end to end,
  // through the real routing, by the one behaviour that cannot happen without it.
  const COMPANION = {
    kind: 'companion', presentation: 'readalong', companionId: 'cmp_1', title: 'Psalms',
    parts: [{ id: 'p1', title: 'Psalms 49', contentId: 'readalong:scripture/ps-49' }],
    state: {}, participation: 'required',
  };

  it('a required companion the household already satisfied opens straight onto its code', async () => {
    companionProgressMock.mockResolvedValue({
      ok: true, status: 200,
      data: { ok: true, tracked: true, satisfied: true, code: ['B', 'D'], remainingParts: 0, gate: 'open' },
    });
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');

    deliverLaunch('kid1', COMPANION);

    expect(await screen.findByTestId('readalong-code')).toHaveTextContent('BD');
    expect(companionProgressMock).toHaveBeenCalledWith('cmp_1', expect.objectContaining({
      partId: 'p1', playedRanges: [], maxRate: 1,
    }));
  });

  it('an optional companion opens with no gate probe and no card', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');

    deliverLaunch('kid1', { ...COMPANION, participation: 'optional' });

    await screen.findByTestId('player-stub');
    expect(companionProgressMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('readalong-finish')).toBeNull();
  });

  it('bank launch for an unknown bankId does nothing visible and logs a warn', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await openLibraryAndWaitForBanks(); // banks state resolved deterministically

    deliverLaunch('kid1', { kind: 'bank', bankId: 'nonexistent', unitId: 'u1', sessionId: 'ses_1' });

    await waitFor(() => expect(bankLogMock).toHaveBeenCalledWith('not-found', { bankId: 'nonexistent' }));
    expect(screen.queryByText('WA?')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Still in the Library, no runner opened.
    expect(screen.getByText('Caps')).toBeInTheDocument();
  });
});

// Task 14 of the book-shelf plan: a `book-log` launch target — the reading
// code, resolved by the agenda — mounts the shelf beside the cube, the reels
// and the ladder. The grant is the shelf's only identity (design §2), so a
// target without one, or without a learner, is refused with `false` and the
// keypad keeps its card up.
describe('SchoolApp — book-log launch target mounts the reading shelf', () => {
  const BOOK_TARGET = { kind: 'program', program: 'book-log', learnerId: 'kid1', bookGrant: 'signed-book-grant' };

  async function renderOpenPanel() {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');
    expect(typeof launchHook.onLaunch).toBe('function');
  }

  it('a book-log target with a grant and a learner mounts the shelf, not the cube, and answers true', async () => {
    await renderOpenPanel();

    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch(BOOK_TARGET, 'kid1');
    });

    expect(await mounted).toBe(true);
    expect(await screen.findByRole('heading', { name: 'Reading' })).toBeInTheDocument();
    expect(document.querySelector('.school-books')).not.toBeNull();
    expect(screen.queryByTestId('cube-stub')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    // The mount contract: the learner and grant from the target, the idle
    // knob from the panel's own lock config (the default here — no screen
    // config in `open` mode), and an exit the shelf can call.
    expect(bookShelfProps).toHaveBeenCalled();
    const props = bookShelfProps.mock.calls.at(-1)[0];
    expect(props.learnerId).toBe('kid1');
    expect(props.grant).toBe('signed-book-grant');
    expect(props.idleTimeoutSeconds).toBe(DEFAULT_IDLE_TIMEOUT_SECONDS);
    expect(typeof props.onExit).toBe('function');

    // Logged as a launch, never with the grant.
    expect(bookShelfLogMock).toHaveBeenCalledWith('launch', { learnerId: 'kid1' });
    expect(JSON.stringify(bookShelfLogMock.mock.calls)).not.toContain('signed-book-grant');
  });

  it('a book-log target without a grant answers false and mounts nothing', async () => {
    await renderOpenPanel();

    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch({ kind: 'program', program: 'book-log', learnerId: 'kid1' }, 'kid1');
    });

    expect(await mounted).toBe(false);
    expect(document.querySelector('.school-books')).toBeNull();
    expect(bookShelfProps).not.toHaveBeenCalled();
    // Refused by THIS branch — named, and not as a fall-through.
    expect(bookShelfLogMock).toHaveBeenCalledWith('launch-refused', { reason: 'no-grant' });
    expect(bankLogMock).not.toHaveBeenCalledWith('launch-unroutable', expect.anything());
    // Still home: the subject wall.
    expect(screen.getByText('Civilization')).toBeInTheDocument();
  });

  it('a book-log target with no learner anywhere answers false and mounts nothing', async () => {
    await renderOpenPanel();

    let mounted;
    await act(async () => {
      mounted = launchHook.onLaunch({ kind: 'program', program: 'book-log', bookGrant: 'signed-book-grant' }, null);
    });

    expect(await mounted).toBe(false);
    expect(document.querySelector('.school-books')).toBeNull();
    expect(bookShelfProps).not.toHaveBeenCalled();
    expect(bookShelfLogMock).toHaveBeenCalledWith('launch-refused', { reason: 'no-learner' });
    expect(JSON.stringify(bookShelfLogMock.mock.calls)).not.toContain('signed-book-grant');
    expect(bankLogMock).not.toHaveBeenCalledWith('launch-unroutable', expect.anything());
    expect(screen.getByText('Civilization')).toBeInTheDocument();
  });
});

// The path that actually exists for the shelf. `BookLogProgramLauncher.launch()`
// is inert and nothing broadcasts `school.launch` for `book-log`; a child
// types the reading code at the LOCKED wall panel, `/act` answers
// `outcome: 'mount'`, and `useSelfService.launchTarget` hands the effect to
// `onPortalLaunch`. Driven through the real keypad, the real hook and the
// real routing, with only the two HTTP calls faked to what the backend sends
// (`RunSelfServiceAction`: `{ ...target, programId, unitId, learnerId }`).
describe('SchoolApp — the reading code at the locked panel opens the shelf', () => {
  // `ResolveAccessCode` answers `{ ok, learner: '<id>', subject, title,
  // sentence, ...projection }`; the top-level `learner` is what the hook
  // claims identity from, and the shelf's guard reads that identity.
  const READING_CARD = {
    ok: true, learner: 'kid1', subject: 'english', title: 'Reading', sentence: null,
    schema: 'school.self-service-card/v2',
    context: {
      learner: { id: 'kid1', displayName: 'Alpha', avatar: { kind: 'learner', id: 'kid1' } },
      taxonomy: { subject: { id: 'english', label: 'English' } },
      trail: [{ kind: 'subject', id: 'english', label: 'English' }],
      progress: [],
    },
    presentation: { status: 'ready', message: null },
    actions: [
      { kind: 'program', label: 'Open my books', target: 'book-log', role: 'primary' },
      { kind: 'exit', label: 'Go back', role: 'secondary' },
    ],
  };
  const bookGrant = new HmacSchoolBookGrantIssuer({ key: 'isolated-school-app-reading-test-key' }).issue({ learnerId: 'kid1' });
  const MOUNT_EFFECT = {
    kind: 'program', program: 'book-log', programId: 'book-log', unitId: null,
    learnerId: 'kid1', bookGrant,
  };

  /** A wall-panel jab: pointerdown lands the key, the click is its own release. */
  const jab = (name) => {
    const key = screen.getByRole('button', { name });
    fireEvent.pointerDown(key);
    fireEvent.click(key);
  };

  async function typeCodeAndOpen(confirmIdentity = false) {
    resolveMock.mockResolvedValue({ ok: true, status: 200, data: { ...READING_CARD, presentation: { ...READING_CARD.presentation, confirmIdentity } } });
    actMock.mockResolvedValue({
      ok: true, status: 200,
      data: { outcome: 'mount', sentence: 'Opening it here on the screen.', effect: MOUNT_EFFECT },
    });
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    for (const d of '123456') jab(d);
    if (confirmIdentity) {
      const open = await screen.findByRole('button', { name: "Open Alpha's books" });
      expect(actMock).not.toHaveBeenCalled();
      fireEvent.click(open);
    }
    await waitFor(() => expect(actMock).toHaveBeenCalledWith({ code: '123456', action: 'program' }));
  }

  it('resolve → act → mount: the shelf, with the grant, and no second Done over it', async () => {
    await typeCodeAndOpen();

    expect(await screen.findByRole('heading', { name: 'Reading' })).toBeInTheDocument();
    const props = bookShelfProps.mock.calls.at(-1)[0];
    expect(props.learnerId).toBe('kid1');
    expect(props.grant).toBe(bookGrant);
    expect(props.idleTimeoutSeconds).toBe(DEFAULT_IDLE_TIMEOUT_SECONDS);
    // The card closed (a confirmed mount), the keypad is behind the shelf,
    // and the locked panel's own Done overlay stays off the workspace.
    expect(selfServiceErrorMock).not.toHaveBeenCalledWith('mount.refused', expect.anything());
    expect(screen.queryByTestId('selfservice-keypad')).toBeNull();
    expect(screen.queryByTestId('selfservice-section-exit')).toBeNull();
    expect(bookShelfLogMock).toHaveBeenCalledWith('launch', { learnerId: 'kid1' });
  });

  it('one identity confirmation opens the books directly', async () => {
    await typeCodeAndOpen(true);
    expect(await screen.findByRole('heading', { name: 'Reading' })).toBeInTheDocument();
    expect(actMock).toHaveBeenCalledTimes(1);
  });

  it('the shelf’s Done reloads persisted reading on the live board', async () => {
    await typeCodeAndOpen();
    await screen.findByRole('heading', { name: 'Reading' });

    const readsBeforeExit = schoolApi.teacherDay.mock.calls.length;
    schoolApi.teacherDay.mockResolvedValue({ ok: true, data: { studyDay: '2026-09-07', learners: [
      { learnerId: 'kid1', sessions: [], readingActivity: { status: 'ok', studyDay: '2026-09-07', hasActivity: true, progressCount: 1, finishedCount: 0, bookCount: 1 } },
    ] } });
    await act(async () => { bookShelfProps.mock.calls.at(-1)[0].onExit('done'); });
    expect(await screen.findByRole('img', { name: 'Reading: done, 1 book, 1 progress entry' })).toBeInTheDocument();
    expect(schoolApi.teacherDay.mock.calls.length).toBeGreaterThan(readsBeforeExit);
    expect(schoolApi.teacherDay).toHaveBeenLastCalledWith(null, { learnerId: 'kid1' });
    expect(schoolApi.agendaPreview).toHaveBeenCalledWith('kid1', '2026-09-07');

    expect(screen.queryByRole('heading', { name: 'Reading' })).toBeNull();
    expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
  });

  it('an identity lapse with the shelf up returns the panel to the keypad, never a blank wall', async () => {
    await typeCodeAndOpen();
    await screen.findByRole('heading', { name: 'Reading' });

    // The 10-minute lapse is judged on the NEXT input after the gap
    // (useIdleGap), so: the clock jumps, then one touch.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    try {
      await act(async () => { fireEvent.pointerDown(window); });
    } finally {
      clock.mockRestore();
    }

    expect(screen.queryByRole('heading', { name: 'Reading' })).toBeNull();
    expect(document.querySelector('.school-books')).toBeNull();
    expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
  });
});

// The coin bank (economy slice 1, C3): the panel's bank door mints a grant,
// the target lands in `onPortalLaunch`, and the bank screen mounts over the
// locked panel with its own Back. Memory only, and it closes on a lapse.
describe('SchoolApp — the bank door opens one kid\'s bank on the locked panel', () => {
  const BANK_TARGET = { kind: 'program', program: 'economy-bank', learnerId: 'kid1' };
  beforeEach(() => {
    earningsRosterMock.mockReset().mockImplementation(async () => pricedKid1());
    bankOpenMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: { launchTarget: BANK_TARGET } });
    economyBankMock.mockReset().mockResolvedValue({ ok: true, status: 200, data: {
      mode: 'live', balances: { silver: 6, gold: 3, gems: 0 }, history: [], pass: {}, offers: {},
      weekEndsAt: null, weekEndsOn: null, studyDay: '2026-09-07',
    } });
    window.history.replaceState({}, '', '/');
  });

  async function openBankFromDoor() {
    render(<SchoolApp mode="locked" />);
    // A whole locked SchoolApp: the coin cell exists only once the status board's
    // per-kid loads settle, which outran the 15s default on a loaded host.
    const slow = { timeout: 45000 };
    await screen.findByTestId('selfservice-keypad', {}, slow);
    const door = await screen.findByRole('button', { name: "Open Alpha's rewards" }, slow);
    await act(async () => { fireEvent.click(door); });
    const rewards = await screen.findByRole('dialog', { name: "Alpha's rewards" }, slow);
    expect(bankOpenMock).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(rewards).getByRole('button', { name: 'Bank log' })); });
    return screen.findByTestId('bank-screen', {}, slow);
  }

  it('chest → personal rewards → the kid\'s bank, with no Done overlay and no path of its own', { timeout: 120000 }, async () => {
    const path = window.location.pathname;
    const bank = await openBankFromDoor();
    expect(bankOpenMock).toHaveBeenCalledWith(expect.objectContaining({ learnerId: 'kid1' }));
    expect(bank).toHaveTextContent('Alpha');
    expect(await screen.findByTestId('bank-balances')).toHaveTextContent('6');
    expect(screen.queryByTestId('selfservice-keypad')).toBeNull();
    expect(screen.queryByRole('dialog', { name: "Alpha's rewards" })).toBeNull();
    expect(screen.queryByTestId('selfservice-section-exit')).toBeNull();
    expect(window.location.pathname).toBe(path);

    fireEvent.click(within(bank).getByTestId('screen-header-back'));
    expect(screen.queryByTestId('bank-screen')).toBeNull();
    expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
  });

  // The testing door's bank views (`/go/<learner>/bank[/<tab>]`, `/go/<learner>/rewards`):
  // so a test or a screenshot can land on each view without tapping through.
  describe('deep links to each bank view', () => {
    const slow = { timeout: 45000 };
    it.each([
      ['/school/go/kid1/bank', 'history'],
      ['/school/go/kid1/bank/earn', 'earn'],
      ['/school/go/kid1/bank/spend', 'spend'],
    ])('%s opens the bank through the real door on the %s tab', { timeout: 120000 }, async (path, tab) => {
      window.history.replaceState({}, '', path);
      render(<SchoolApp mode="locked" />);
      const bank = await screen.findByTestId('bank-screen', {}, slow);
      expect(bankOpenMock).toHaveBeenCalledWith(expect.objectContaining({ learnerId: 'kid1' }));
      expect(within(bank).getByTestId(`bank-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
      // The bank stays memory-only: the door's path does not survive the launch.
      expect(window.location.pathname).toBe('/school');
    });

    it('refuses a tab the bank does not have, before asking the door', async () => {
      window.history.replaceState({}, '', '/school/go/kid1/bank/vault');
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByText(/The bank has no "vault" tab/, {}, slow)).toBeInTheDocument();
      expect(bankOpenMock).not.toHaveBeenCalled();
    });

    it('says so when the door refuses the learner', async () => {
      bankOpenMock.mockResolvedValue({ ok: false, status: 403, data: { error: 'Choose a current School learner.' } });
      window.history.replaceState({}, '', '/school/go/kid1/bank');
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByText('The bank could not open for Alpha.', {}, slow)).toBeInTheDocument();
      expect(screen.queryByTestId('bank-screen')).toBeNull();
    });

    it('/school/go/kid1/rewards puts the board up with that kid\'s rewards modal open', { timeout: 120000 }, async () => {
      window.history.replaceState({}, '', '/school/go/kid1/rewards');
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByRole('dialog', { name: "Alpha's rewards" }, slow)).toBeInTheDocument();
      expect(screen.getByTestId('selfservice-keypad')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/school');
      expect(bankOpenMock).not.toHaveBeenCalled();
    });
  });

  it('an identity lapse closes the bank: the keypad, never someone\'s coins', { timeout: 120000 }, async () => {
    await openBankFromDoor();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    try {
      await act(async () => { fireEvent.pointerDown(window); });
    } finally {
      clock.mockRestore();
    }
    expect(screen.queryByTestId('bank-screen')).toBeNull();
    expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
  });

  it('a bank target for one kid launched as another answers false and mounts nothing', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');
    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch({ kind: 'program', program: 'economy-bank', learnerId: 'kid2' }, 'kid1');
    });
    expect(await mounted).toBe(false);
    expect(screen.queryByTestId('bank-screen')).toBeNull();
    expect(bankLogMock).toHaveBeenCalledWith('economy-bank-refused', { reason: 'learner-mismatch' });
  });

  it('a refusal sheet does not outlive the resting view: a runner and home again leave no sheet', async () => {
    bankOpenMock.mockResolvedValue({ ok: false, status: 403, data: { error: 'Choose a current School learner.' } });
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    const door = await screen.findByRole('button', { name: "Open Alpha's rewards" });
    await act(async () => { fireEvent.click(door); });
    const rewards = await screen.findByRole('dialog', { name: "Alpha's rewards" });
    await act(async () => { fireEvent.click(within(rewards).getByRole('button', { name: 'Bank log' })); });
    expect(screen.getByRole('dialog', { name: 'Whose bank' })).toBeInTheDocument();

    // Something else takes the panel (a reading shelf, here), then goes home.
    await act(async () => {
      launchHook.claim('kid1');
      void launchHook.onLaunch({ kind: 'program', program: 'book-log', learnerId: 'kid1', bookGrant: 'g' }, 'kid1');
    });
    expect(screen.queryByRole('dialog', { name: 'Whose bank' })).toBeNull();
    await act(async () => { bookShelfProps.mock.calls.at(-1)[0].onExit('done'); });
    expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Whose bank' })).toBeNull();
    expect(screen.queryByText('Choose a current School learner.')).toBeNull();
  });

  it('a code typed under a refusal sheet takes the panel, and the sheet is gone when it returns', async () => {
    bankOpenMock.mockResolvedValue({ ok: false, status: 403, data: { error: 'Choose a current School learner.' } });
    resolveMock.mockResolvedValue({ ok: true, status: 200, data: {
      ok: true, learner: 'kid1', subject: 'math', title: 'Math', sentence: null,
      schema: 'school.self-service-card/v2',
      context: { learner: { id: 'kid1', displayName: 'Alpha' }, taxonomy: { subject: { id: 'math', label: 'Math' } }, trail: [], progress: [] },
      presentation: { status: 'ready', message: null },
      actions: [{ kind: 'print', label: 'Print it', role: 'primary' }, { kind: 'exit', label: 'Go back', role: 'secondary' }],
    } });
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    const door = await screen.findByRole('button', { name: "Open Alpha's rewards" });
    await act(async () => { fireEvent.click(door); });
    const rewards = await screen.findByRole('dialog', { name: "Alpha's rewards" });
    await act(async () => { fireEvent.click(within(rewards).getByRole('button', { name: 'Bank log' })); });
    expect(screen.getByRole('dialog', { name: 'Whose bank' })).toBeInTheDocument();
    for (const d of '123456') {
      const key = screen.getByRole('button', { name: d });
      fireEvent.pointerDown(key);
      fireEvent.click(key);
    }
    await waitFor(() => expect(screen.queryByTestId('selfservice-keypad')).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Whose bank' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Go back' })));
    expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Whose bank' })).toBeNull();
  });
});

// The code-free door: `/school/go/<learner>/<program>`, for a grown-up's
// browser. Every runner behind it gates on `currentUser`, which is a lookup
// into the ROSTER — so a learner the roster does not know produces a claim
// nobody matches, a launch that reports success, and a panel that paints
// nothing. A disposable test rig built for an adult found exactly that: a
// black screen, no error, nothing in the console.
describe('SchoolApp — the code-free door', () => {
  it('says an off-roster learner cannot be opened rather than painting nothing', async () => {
    const oldUrl = window.location.pathname;
    window.history.replaceState({}, '', '/school/go/grownup/sentence-ladder/glossika-korean');
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByText(/the learner in this link is not on the School roster/i)).toBeInTheDocument();
      // Refused before anything was minted: no grant was even asked for.
      expect(directLaunchMock).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Back to School' })).toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('lets a learner leave while a direct launch is pending and ignores the late response', async () => {
    let reply;
    directLaunchMock.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
    const oldUrl = window.location.pathname;
    window.history.replaceState({}, '', '/school/go/kid1/sentence-ladder/glossika-korean');
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      await waitFor(() => expect(directLaunchMock).toHaveBeenCalledTimes(1));
      const back = screen.getByRole('button', { name: 'Back to School' });
      fireEvent.click(back);
      await act(async () => {
        reply({ ok: false, status: 404, data: null });
      });
      expect(screen.queryByRole('button', { name: 'Back to School' })).toBeNull();
      expect(screen.queryByText(/sentence ladder isn’t available/i)).toBeNull();
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('retries a connection failure once per activation and keeps the retry focused', async () => {
    let reply;
    directLaunchMock.mockRejectedValueOnce(new Error('offline'));
    directLaunchMock.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const oldUrl = window.location.pathname;
    window.history.replaceState({}, '', '/school/go/kid1/sentence-ladder/glossika-korean');
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByRole('alert')).toHaveTextContent('School could not connect.');
      const retry = screen.getByRole('button', { name: 'Try again' });
      retry.focus();
      fireEvent.click(retry);
      expect(retry).toHaveFocus();
      expect(retry).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('heading', { name: 'Sentence Ladder' })).toBeInTheDocument();
      fireEvent.click(retry);
      expect(directLaunchMock).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Back to School' })).toBeInTheDocument();
      await act(async () => reply({ ok: false, status: 503, data: null }));
      expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
      expect(retry).toHaveAttribute('aria-disabled', 'false');
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('still opens the door for a learner the roster knows', async () => {
    const oldUrl = window.location.pathname;
    window.history.replaceState({}, '', '/school/go/kid1/sentence-ladder/glossika-korean');
    coursesMock.mockResolvedValue({
      ok: true, status: 200,
      data: [{ id: 'glossika-korean', label: 'Glossika Korean', languages: { source: 'EN', target: 'KR' }, size: 3000 }],
    });
    directLaunchMock.mockResolvedValue({
      ok: true,
      status: 200,
      data: { target: { kind: 'program', program: 'sentence-ladder', corpusId: 'glossika-korean', studyGrant: 'signed-grant' } },
    });
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByText('Day 1')).toBeInTheDocument();
      expect(directLaunchMock).toHaveBeenCalledWith('kid1', 'sentence-ladder', 'glossika-korean');
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });
});

// Everything the ladder logs per sentence is at `debug`, and `debug` never
// leaves the browser. The switch everybody writes down — set
// `window.DAYLIGHT_LOG_LEVEL` in the console — does nothing on this surface,
// because `Logger.js` reads its level only from `configure()`. So the events
// were unreachable in production, silently, which is worse than not having
// them: the runbook said to turn them on and turning them on did nothing.
describe('SchoolApp — turning the diagnostics up', () => {
  it('raises the log level for a ?debug=1 session and puts it back on the way out', async () => {
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/school?debug=1');
    try {
      const view = render(<SchoolApp clear={() => {}} mode="open" />);
      await waitFor(() => expect(configureLoggerMock).toHaveBeenCalledWith({ level: 'debug' }));
      configureLoggerMock.mockClear();
      view.unmount();
      expect(configureLoggerMock).toHaveBeenCalledWith({ level: 'info' });
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('leaves an ordinary session alone — the store is shared and capped', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');
    expect(configureLoggerMock).not.toHaveBeenCalled();
  });
});

it('Portal scans pile up while the keypad is busy, and one face files the pile — no shelf, no claim', async () => {
  const oldUrl = window.location.pathname;
  window.history.replaceState({}, '', '/screens/portal');
  const pileOf = (over) => ({ ok: true, data: { pile: { screenId: 'portal', reader: null, live: true, quietGapMs: 120000, lastScanAt: new Date().toISOString(), cards: [], ...over } } });
  const card = { id: 'card-1', isbn13: '9780064400558', status: 'ready', state: 'unfiled', duplicates: 0, book: { isbn13: '9780064400558', title: 'Hatchet' } };
  const r = render(<SchoolApp mode="locked" />);
  try {
    await screen.findByTestId('selfservice-keypad');
    fireEvent.click(screen.getByRole('button', { name: '1' }));
    schoolApi.bookScans.pile.mockResolvedValue(pileOf({ cards: [card] }));
    await act(async () => h.byTopic.school({ type: 'school.book-scan', screenId: 'portal', intentId: card.id }));
    // Deferred while digits are half-typed, but NOT a dead end: the corner
    // offers the pile, and opening it files nothing by itself.
    expect(screen.queryByRole('heading', { name: /Books to file/ })).toBeNull();
    expect(screen.getByText('1 book scanned — open when ready')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open it' })); });
    expect(schoolApi.bookScans.filePile).not.toHaveBeenCalled();
    await screen.findByRole('heading', { name: 'Books to file · 1' });
    schoolApi.bookScans.filePile.mockResolvedValue(pileOf({ reader: 'kid1', cards: [{ ...card, state: 'filed', learnerId: 'kid1', outcome: 'finished-new' }] }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Alpha' })); });
    expect(schoolApi.bookScans.filePile).toHaveBeenCalledWith({ screenId: 'portal', learnerId: 'kid1' });
    expect(schoolApi.bookScans.claim).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Filing to Alpha' })).toBeInTheDocument();
  } finally { r.unmount(); window.history.replaceState({}, '', oldUrl); }
});

it('a scan while a child\'s shelf asks for a barcode is claimed for that child, and the pile stands aside', async () => {
  const oldUrl = window.location.pathname;
  window.history.replaceState({}, '', '/screens/portal');
  schoolApi.bookScans.open.mockResolvedValue({ ok: true, data: { launchTarget: { kind: 'program', program: 'book-log', learnerId: 'kid1', bookGrant: 'door-grant' } } });
  const r = render(<SchoolApp mode="locked" />);
  try {
    await screen.findByTestId('selfservice-keypad');
    await act(async () => { fireEvent.click(screen.getByTestId('book-shelf-door')); });
    const who = screen.getByRole('dialog', { name: 'Who is logging a book' });
    await act(async () => { fireEvent.click(within(who).getByRole('button', { name: 'Alpha' })); });
    await waitFor(() => expect(bookShelfProps.mock.calls.at(-1)?.[0]).toMatchObject({ learnerId: 'kid1', grant: 'door-grant' }));
    // Asking for a barcode: the scan is this child's (2026-09-30).
    await act(async () => bookShelfProps.mock.calls.at(-1)[0].onScanReadyChange(true));
    const next = { id: 'next-scan', screenId: 'portal', isbn13: '9780439023528', status: 'ready', book: { isbn13: '9780439023528', title: 'Next book' }, expiresAt: new Date(Date.now() + 300000).toISOString() };
    // As the server does: a claimed scan's card leaves the unfiled pile.
    schoolApi.bookScans.claim.mockImplementation(async () => {
      schoolApi.bookScans.pile.mockResolvedValue({ ok: true, data: { pile: { screenId: 'portal', reader: 'kid2', live: true, quietGapMs: 120000, lastScanAt: new Date().toISOString(),
        cards: [{ id: 'next-scan', isbn13: next.isbn13, status: 'ready', state: 'claimed', duplicates: 0, book: next.book }] } } });
      return { ok: true, data: { intentId: next.id, launchTarget: { kind: 'program', program: 'book-log', learnerId: 'kid1', bookGrant: 'scoped-grant' }, bookEntry: { isbn13: next.isbn13, book: next.book } } };
    });
    schoolApi.bookScans.pending.mockResolvedValue({ ok: true, data: { intent: next } });
    schoolApi.bookScans.pile.mockResolvedValue({ ok: true, data: { pile: { screenId: 'portal', reader: 'kid2', live: true, quietGapMs: 120000, lastScanAt: new Date().toISOString(),
      cards: [{ id: 'next-scan', isbn13: next.isbn13, status: 'ready', state: 'unfiled', duplicates: 0, book: next.book }] } } });
    await act(async () => h.byTopic.school({ type: 'school.book-scan', screenId: 'portal', intentId: next.id }));
    await waitFor(() => expect(schoolApi.bookScans.claim).toHaveBeenLastCalledWith('next-scan', { screenId: 'portal', learnerId: 'kid1' }));
    expect(schoolApi.bookScans.filePile.mock.calls).toEqual([]);
    expect(screen.queryByRole('heading', { name: /Books to file/ })).toBeNull();
    await waitFor(() => expect(bookShelfProps.mock.calls.at(-1)?.[0]).toMatchObject({
      learnerId: 'kid1', grant: 'scoped-grant', initialBookEntry: { intentId: 'next-scan', isbn13: next.isbn13 },
    }));
    // Handed to the mounted shelf, not delivered by remounting it (2026-11-05).
    expect(bookShelfMounts).toHaveBeenCalledTimes(1);
  } finally { r.unmount(); window.history.replaceState({}, '', oldUrl); }
});

describe('SchoolApp — card-ladder flashcards target', () => {
  const TARGET = { kind: 'program', program: 'flashcards', deckId: 'language/korean/week-01-classroom', policy: { mode: 'card-ladder' } };

  it('mounts the card ladder (not the FSRS player) for the launched learner and answers true', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');
    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch(TARGET, 'kid1');
    });
    expect(await mounted).toBe(true);
    expect(await screen.findByTestId('card-ladder-stub')).toBeInTheDocument();
    const props = cardLadderProps.mock.calls.at(-1)[0];
    expect(props.descriptor).toEqual({ deckId: 'language/korean/week-01-classroom', userId: 'kid1', test: false, scenario: null, entry: null, unitId: null });
    expect(typeof props.onExit).toBe('function');
    expect(typeof props.resolveAssetUrl).toBe('function');
  });

  // 2026-11-30: a finished deck's summary closes itself and calls onExit.
  // Launching set BOTH the activity and the page to `flashcards`, and the exit
  // cleared only the activity — nothing draws a `flashcards` page without one,
  // so the child was left on a blank page with only the corner Done. Leaving
  // the program must land on the day exactly as that Done does.
  it('finishing the deck returns the open screen to the day, never a blank page', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');
    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch(TARGET, 'kid1');
    });
    expect(await mounted).toBe(true);
    expect(await screen.findByTestId('card-ladder-stub')).toBeInTheDocument();
    await act(async () => { cardLadderProps.mock.calls.at(-1)[0].onExit(); });
    expect(screen.queryByTestId('card-ladder-stub')).toBeNull();
    expect(screen.getByText('Civilization')).toBeInTheDocument();
  });

  it('finishing the deck on the locked panel returns to the keypad, not a page holding only Done', async () => {
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch(TARGET, 'kid1');
    });
    expect(await mounted).toBe(true);
    expect(screen.getByTestId('card-ladder-stub')).toBeInTheDocument();
    await act(async () => { cardLadderProps.mock.calls.at(-1)[0].onExit(); });
    expect(screen.queryByTestId('card-ladder-stub')).toBeNull();
    expect(screen.queryByTestId('selfservice-section-exit')).toBeNull();
    expect(screen.getByTestId('selfservice-keypad')).toBeInTheDocument();
  });

  it('answers false without a deck', async () => {
    render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization');
    let mounted;
    await act(async () => { mounted = launchHook.onLaunch({ ...TARGET, deckId: null }, 'kid1'); });
    expect(await mounted).toBe(false);
    expect(screen.queryByTestId('card-ladder-stub')).toBeNull();
  });
});

describe('SchoolApp — the /test door', () => {
  const TARGET = { kind: 'program', program: 'flashcards', deckId: 'language/korean/week-01-classroom', policy: { mode: 'card-ladder' } };

  it('/go/<learner>/card-ladder/test mounts a test sitting with the ?scenario= seed', async () => {
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/school/go/test-learner/card-ladder/test?scenario=round-end');
    schoolApi.roster.mockResolvedValue({ ok: true, status: 200, data: [{ id: 'kid1', name: 'Alpha', birthyear: 2016 }, { id: 'test-learner', name: 'Tester', birthyear: 2016 }] });
    directLaunchMock.mockResolvedValue({ ok: true, status: 200, data: { target: TARGET } });
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByTestId('card-ladder-stub')).toBeInTheDocument();
      // The reserved final segment is a flag, never an instance.
      expect(directLaunchMock).toHaveBeenCalledWith('test-learner', 'card-ladder', null);
      expect(cardLadderProps.mock.calls.at(-1)[0].descriptor).toEqual({
        deckId: 'language/korean/week-01-classroom', userId: 'test-learner', test: true, scenario: 'round-end', entry: null, unitId: null,
      });
    } finally {
      window.history.replaceState({}, '', oldUrl);
      schoolApi.roster.mockResolvedValue({ ok: true, status: 200, data: [{ id: 'kid1', name: 'Alpha', birthyear: 2016 }] });
    }
  });

  it('the pre-rename /go/<learner>/word-ladder/test door opens the card ladder, even on a word-ladder policy', async () => {
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/school/go/test-learner/word-ladder/test?scenario=round-end');
    schoolApi.roster.mockResolvedValue({ ok: true, status: 200, data: [{ id: 'kid1', name: 'Alpha', birthyear: 2016 }, { id: 'test-learner', name: 'Tester', birthyear: 2016 }] });
    directLaunchMock.mockResolvedValue({ ok: true, status: 200, data: { target: { ...TARGET, policy: { mode: 'word-ladder' } } } });
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByTestId('card-ladder-stub')).toBeInTheDocument();
      expect(directLaunchMock).toHaveBeenCalledWith('test-learner', 'card-ladder', null);
      expect(cardLadderProps.mock.calls.at(-1)[0].descriptor).toMatchObject({ userId: 'test-learner', test: true, scenario: 'round-end' });
    } finally {
      window.history.replaceState({}, '', oldUrl);
      schoolApi.roster.mockResolvedValue({ ok: true, status: 200, data: [{ id: 'kid1', name: 'Alpha', birthyear: 2016 }] });
    }
  });

  it('a /test URL for a program without test mode is refused before anything is minted', async () => {
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/school/go/test-learner/book-log/test');
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByText("Test mode isn't available for Reading.")).toBeInTheDocument();
      expect(directLaunchMock).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('a /test door whose target is not a card ladder is refused, never mounted live', async () => {
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/school/go/kid1/card-ladder/test');
    directLaunchMock.mockResolvedValue({ ok: true, status: 200, data: { target: { kind: 'program', program: 'flashcards', deckId: 'deck-x', policy: { mode: 'fsrs' } } } });
    schoolApi.flashcardDeck.mockClear();
    try {
      render(<SchoolApp clear={() => {}} mode="open" />);
      expect(await screen.findByText("Test mode isn't available for Card Ladder.")).toBeInTheDocument();
      expect(directLaunchMock).toHaveBeenCalledWith('kid1', 'card-ladder', null);
      expect(schoolApi.flashcardDeck).not.toHaveBeenCalled();
      expect(screen.queryByTestId('card-ladder-stub')).toBeNull();
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });
});


describe('SchoolApp — Gratitude authorization from the real keypad hook', () => {
  const today = '2026-11-16';
  const key = 'isolated-gratitude-launch-test-key-32bytes';
  const grants = new HmacSchoolGratitudeGrantIssuer({ key });
  const signedGrant = grants.issue({ learnerId: 'kid1', days: [today] });

  async function openFromKeypad(gratitudeGrant) {
    resolveMock.mockResolvedValue({ ok: true, status: 200, data: {
      ok: true, learner: 'kid1',
      context: { learner: { id: 'kid1', displayName: 'Alpha' }, trail: [], progress: [] },
      presentation: { status: 'ready', message: null },
      actions: [{ kind: 'program', label: 'Open Gratitude', target: 'gratitude', role: 'primary' }],
    } });
    actMock.mockResolvedValue({ ok: true, status: 200, data: {
      outcome: 'mount', sentence: 'Opening it here on the screen.',
      mountProtocol: 1, mountReceipt: 'test-opaque-receipt', mountExpiresAt: new Date(Date.now()+120000).toISOString(),
      effect: { kind: 'program', program: 'gratitude', programId: 'gratitude', unitId: 'gratitude:daily', learnerId: 'kid1', today, gratitudeGrant },
    } });
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    for (const digit of '123456') {
      const button = screen.getByRole('button', { name: digit });
      fireEvent.pointerDown(button);
      fireEvent.click(button);
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Open Gratitude' }));
    await waitFor(() => expect(actMock).toHaveBeenCalledWith({ code: '123456', action: 'program' }));
  }

  // Keep the runner, API client, route guard and HMAC verifier real. Only the
  // fetch transport is replaced; the router runs in memory without a server.
  function serveGratitude(service) {
    const router = createSchoolGratitudeRouter({ service, grants });
    return vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => new Promise((resolve, reject) => {
      if (!String(url).startsWith('/api/v1/school/gratitude/')) {
        resolve({ ok: false, status: 404, json: async () => ({}) });
        return;
      }
      const path = String(url).replace('/api/v1/school/gratitude', '');
      const req = { method: options.method, url: path, headers: options.headers, get: name => options.headers[name] };
      const res = {
        statusCode: 200,
        status(status) { this.statusCode = status; return this; },
        json(data) { resolve({ ok: this.statusCode < 400, status: this.statusCode, json: async () => data }); },
      };
      router.handle(req, res, error => reject(error ?? new Error(`Unexpected request: ${path}`)));
    }));
  }

  it('opens the authorized activity with the launcher grant, learner and today intact', async () => {
    const service = { open: vi.fn(async () => ({ learnerId: 'kid1', studyDay: today, today, serverNow: '2026-11-16T18:00:00Z', phase: 'draft', draft: null, prompt: { id: 'gratitude', text: 'What are you grateful for today?', required: true } })) };
    const transport = serveGratitude(service);
    try {
      schoolApi.selfServiceMountAck.mockClear();
      schoolApi.selfServiceMountAck.mockImplementation(async body => {
        expect(document.querySelector('.gratitude-program')).not.toBeNull();
        return { ok: true, data: { ok: true, committed: body.mounted } };
      });
      await openFromKeypad(signedGrant);
      expect(await screen.findByText('What are you grateful for today?')).toBeInTheDocument();
      expect(service.open).toHaveBeenCalledExactlyOnceWith('kid1', today);
      await waitFor(() => expect(schoolApi.selfServiceMountAck).toHaveBeenCalledExactlyOnceWith({ receipt: 'test-opaque-receipt', mounted: true }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
      expect(transport).toHaveBeenCalledWith(`/api/v1/school/gratitude/kid1/day/${today}/open`, expect.objectContaining({ headers: expect.objectContaining({ 'X-School-Gratitude-Grant': signedGrant }) }));
      expect(selfServiceErrorMock).not.toHaveBeenCalledWith('mount.refused', expect.anything());
    } finally { transport.mockRestore(); }
  });

  it('missing or wrong-purpose grant never opens or credits Gratitude', async () => {
    const recordCompletion = vi.fn();
    // These service boundaries would be capable of opening/writing work if
    // the real route guard let an unauthorized request through.
    const service = { open: vi.fn(recordCompletion), submit: vi.fn(recordCompletion) };
    const transport = serveGratitude(service);
    const wrongPurpose = new HmacSchoolBookGrantIssuer({ key }).issue({ learnerId: 'kid1' });
    try {
      schoolApi.selfServiceMountAck.mockReset().mockResolvedValue({ ok: true, data: { ok: true } });
      await openFromKeypad(null);
      await waitFor(() => expect(selfServiceErrorMock).toHaveBeenCalledWith('mount.refused', expect.anything()));
      expect(screen.queryByRole('heading', { name: 'Gratitude' })).toBeNull();
      expect(transport.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/school/gratitude/'))).toHaveLength(0);
      // A nonempty token can render the runner's error shell, but cannot open
      // the authorized activity. Purpose validation belongs to the server.
      await act(async () => { void launchHook.onLaunch({ kind: 'program', program: 'gratitude', learnerId: 'kid1', today, gratitudeGrant: wrongPurpose }, 'kid1'); });
      expect(await screen.findByRole('alert')).toHaveTextContent('Please open Gratitude from School again.');
      const gratitudeMounted = screen.queryByText('What are you grateful for today?') !== null;
      expect(gratitudeMounted).toBe(false);
      expect(service.open).not.toHaveBeenCalled();
      expect(service.submit).not.toHaveBeenCalled();
      expect(recordCompletion).not.toHaveBeenCalled();
    } finally { transport.mockRestore(); }
  });

  // A refresh (or a WebView reload of the Portal) starts a new page: the claim
  // comes back from localStorage only after the roster loads, while the
  // Gratitude launch comes back from sessionStorage on the first render. The
  // identity-change reset must not judge the restored launch against the
  // not-yet-loaded identity, or the child lands on the code pad.
  it('a reload restores the saved launch to the cooldown instead of the code pad', async () => {
    const service = { open: vi.fn(async () => ({ learnerId: 'kid1', studyDay: today, today, serverNow: '2026-11-16T18:00:00Z', phase: 'cooldown', reason: 'nonsense', retryAt: '2026-11-16T18:30:00Z', draft: null, prompt: { id: 'gratitude', text: 'What are you grateful for today?', required: true } })) };
    const transport = serveGratitude(service);
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/screens/portal/gratitude');
    localStorage.setItem('school:user', 'kid1');
    sessionStorage.setItem('school:gratitude-launch:/screens/portal', JSON.stringify({ mountRequestId: 'before-reload', learnerId: 'kid1', gratitudeGrant: signedGrant, today }));
    try {
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByText('Take a little break')).toBeInTheDocument();
      expect(screen.queryByTestId('selfservice-keypad')).toBeNull();
      expect(service.open).toHaveBeenCalledWith('kid1', today);
      expect(window.location.pathname).toBe('/screens/portal/gratitude');
    } finally { transport.mockRestore(); window.history.replaceState({}, '', oldUrl); }
  });

  it('a reload after the claim lapsed still ends the saved launch at the code pad', async () => {
    const service = { open: vi.fn() };
    const transport = serveGratitude(service);
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/screens/portal/gratitude');
    sessionStorage.setItem('school:gratitude-launch:/screens/portal', JSON.stringify({ mountRequestId: 'before-reload', learnerId: 'kid1', gratitudeGrant: signedGrant, today }));
    try {
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
      await waitFor(() => expect(sessionStorage.getItem('school:gratitude-launch:/screens/portal')).toBeNull());
      expect(service.open).not.toHaveBeenCalled();
    } finally { transport.mockRestore(); window.history.replaceState({}, '', oldUrl); }
  });

  // A failed roster fetch leaves no claimed learner, so the restored launch
  // ends like a lapsed claim does. The claim itself is kept for the next load.
  it('a reload whose roster fetch fails ends the saved launch but keeps the claim', async () => {
    const roster = schoolApi.roster.getMockImplementation();
    schoolApi.roster.mockResolvedValue({ ok: false, status: 503, data: null });
    const service = { open: vi.fn() };
    const transport = serveGratitude(service);
    const oldUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/screens/portal/gratitude');
    localStorage.setItem('school:user', 'kid1');
    sessionStorage.setItem('school:gratitude-launch:/screens/portal', JSON.stringify({ mountRequestId: 'before-reload', learnerId: 'kid1', gratitudeGrant: signedGrant, today }));
    try {
      render(<SchoolApp mode="locked" />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the learner list.');
      await waitFor(() => expect(sessionStorage.getItem('school:gratitude-launch:/screens/portal')).toBeNull());
      expect(localStorage.getItem('school:user')).toBe('kid1');
      schoolApi.roster.mockImplementation(roster);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('selfservice-keypad')).toBeInTheDocument();
      expect(service.open).not.toHaveBeenCalled();
    } finally { transport.mockRestore(); schoolApi.roster.mockImplementation(roster); window.history.replaceState({}, '', oldUrl); }
  });
});

it('does not confirm a bank launch that resolves after SchoolApp unmounts', async () => {
  const view = render(<SchoolApp clear={() => {}} mode="open" />);
  await screen.findByText('Civilization');
  await openLibraryAndWaitForBanks();
  let finish;
  schoolApi.bank.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let launch;
  await act(async () => { launchHook.claim('kid1'); launch = launchHook.onLaunch({ kind: 'bank', bankId: 'caps' }, 'kid1'); });
  expect(typeof finish).toBe('function');
  view.unmount();
  let mounted;
  await act(async () => { finish({ ok: true, data: { id: 'caps', items: [] } }); mounted = await launch; });
  expect(await mounted).toBe(false);
});

for (const stop of ['unmount', 'deadline']) {
  it(`resolves a pending bank launch false on ${stop} without waiting for its fetch`, async () => {
    const view = render(<SchoolApp clear={() => {}} mode="open" />);
    await screen.findByText('Civilization'); await openLibraryAndWaitForBanks();
    let finish;
    schoolApi.bank.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const resolved = vi.fn(); const opensBefore = schoolApi.openSession.mock.calls.length;
    vi.useFakeTimers();
    try {
      await act(async () => { launchHook.claim('kid1'); void launchHook.onLaunch({ kind: 'bank', bankId: 'caps' }, 'kid1').then(resolved); });
      expect(typeof finish).toBe('function');
      await act(async () => { if (stop === 'unmount') view.unmount(); else await vi.advanceTimersByTimeAsync(120000); });
      expect(resolved).toHaveBeenCalledExactlyOnceWith(false);
      await act(async () => { finish({ ok: true, data: { id: 'caps', items: [] } }); });
      expect(schoolApi.openSession).toHaveBeenCalledTimes(opensBefore);
      expect(resolved).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); vi.useRealTimers(); }
  });
}

describe('School surface activity lifetime', () => {
  it('renders a granted cube on the locked Portal', async () => {
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch({kind:'program',program:'rubiks-cube',courseId:'beginner-v1',cubeGrant:'g'},'kid1');
    });
    expect(await mounted).toBe(true);
    expect(screen.getByTestId('cube-stub')).toBeInTheDocument();
  });

  it('opens the cube from its URL with no learner chosen', async () => {
    const oldUrl = window.location.href;
    window.history.replaceState({}, '', '/app/school/rubiks-cube');
    try {
      render(<SchoolApp mode="open" />);
      expect(await screen.findByTestId('cube-stub')).toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', oldUrl);
    }
  });

  it('discards a pending tracked deck after its learner changes', async () => {
    const roster = schoolApi.roster.getMockImplementation();
    schoolApi.roster.mockResolvedValue({ok:true,status:200,data:[{id:'kid1',name:'Alpha'},{id:'kid2',name:'Beta'}]});
    let resolveDeck;
    schoolApi.flashcardDeck.mockImplementationOnce(() => new Promise(resolve => { resolveDeck=resolve; }));
    try {
      render(<SchoolApp mode="locked" />);
      await screen.findByTestId('selfservice-keypad');
      let pending;
      await act(async () => {
        launchHook.claim('kid1');
        pending=launchHook.onLaunch({kind:'program',program:'flashcards',deckId:'deck-a'},'kid1');
      });
      await act(async () => { launchHook.claim('kid2'); });
      let mounted;
      await act(async () => {
        resolveDeck({ok:true,status:200,data:{deck:{id:'deck-a',cards:[]}}});
        mounted=await pending;
      });
      expect(mounted).toBe(false);
      expect(screen.getByTestId('selfservice-keypad')).toBeInTheDocument();
    } finally { schoolApi.roster.mockImplementation(roster); }
  });

  it('closes an active learner-scoped card ladder after an identity lapse', async () => {
    render(<SchoolApp mode="locked" />);
    await screen.findByTestId('selfservice-keypad');
    let mounted;
    await act(async () => {
      launchHook.claim('kid1');
      mounted = launchHook.onLaunch({kind:'program',program:'flashcards',deckId:'deck-a',policy:{mode:'card-ladder'}},'kid1');
    });
    expect(await mounted).toBe(true);
    expect(screen.getByTestId('card-ladder-stub')).toBeInTheDocument();
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+11*60_000);
    try { await act(async () => { fireEvent.pointerDown(window); }); } finally { clock.mockRestore(); }
    expect(screen.queryByTestId('card-ladder-stub')).toBeNull();
    expect(screen.getByTestId('selfservice-keypad')).toBeInTheDocument();
  });
});
