import { useEffect, useId, useRef, useState } from 'react';
import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { cardLadderLog } from "../cardLadderLog.js";
import WordsItem from "./WordsItem.jsx";
import { dictationOffer } from "../CardLadderStartCard.jsx";

const LABELS = {
  flashcards: 'Flashcards', match: 'Match', say: 'Say', write: 'Write', listen: 'Listen', drill: 'Drill', quiz: 'Quiz me',
};
const HELP_MODES = new Set(['say', 'write']);

/**
 * The practice menu (spec §6), after the day's goal or cap. Offers exactly the
 * modes the server listed (`item.modes` — a mode with nothing in it is not
 * sent), plus My words and Done. Say / Write ask With help / Without help —
 * Say offers only the variants the server says have a run (`item.sayHelp`:
 * With help needs term audio, Without help does not); Write shows Without
 * help locked until a word is ready for its sign-off (`item.writeHelp`);
 * Flashcards asks which side faces up; Drill picks its words first. A choice
 * calls `api.practice` and hands the whole `{ok, status, data}` to
 * `onPractice` — the program shows the run's first item or recovers.
 */
export default function MenuItem({ item, api, sittingId, userId, deckId, langs, onPractice, onExit, resumeToday = false, onLearnMore = null, dictation = null, onDictation = null, assessment = null }) {
  const [view, setView] = useState({ name: 'menu' });
  const [startingLabel, setStartingLabel] = useState(null);
  const busy = startingLabel !== null;
  const starting = useRef(false);
  const lockedNoteId = useId();
  const [notice, setNotice] = useState(null);
  const heading = useRef(null);
  const returnButton = useRef(null);
  const previousView = useRef(view.name);
  useEffect(() => {
    if (previousView.current === view.name) return;
    previousView.current = view.name;
    const target = view.name === 'menu' ? returnButton.current ?? heading.current : heading.current;
    target?.focus();
  }, [view.name]);
  const modes = (item.modes ?? []).filter((mode) => LABELS[mode]);
  // Which help variants to offer for a mode. Older servers send no sayHelp: both.
  const helpOptions = (mode) => (mode === 'say' && Array.isArray(item.sayHelp) ? item.sayHelp : [true, false]);
  // Write Without help types from memory, so it is shown LOCKED (with a note)
  // until a word is ready for its sign-off (`item.writeHelp` lacks `false`).
  const locked = (mode, help) => mode === 'write' && help === false && Array.isArray(item.writeHelp) && !item.writeHelp.includes(false);

  const start = async (opts) => {
    if (starting.current) return;
    starting.current = true;
    const body = { userId, filter: 'introduced', ...opts };
    const action = body.mode === 'flashcards' ? (body.frontSide === 'term' ? 'Word first' : 'Meaning first')
      : HELP_MODES.has(body.mode) ? (body.help ? 'With help' : 'Without help')
      : LABELS[body.mode];
    setStartingLabel(action || 'Drill these');
    setNotice(null);
    // `itemMode`, not `mode` — the trace stamp overwrites a colliding `mode` key.
    cardLadderLog.practiceStarted({ itemMode: body.mode, help: body.help ?? null, filter: body.filter, frontSide: body.frontSide ?? null, chosen: body.chosen?.length ?? null });
    let out;
    try {
      out = await api.practice(sittingId, body);
    } catch {
      out = { ok: false, status: 0, data: null };
    } finally {
      starting.current = false;
      setStartingLabel(null);
    }
    // A 404 reopens the sitting (the program does that); anything else leaves
    // the child on the menu, so say so rather than doing nothing.
    if (!out?.ok && out?.status !== 404) {
      setNotice(body.mode === 'drill'
        ? 'Drill failed.'
        : `Couldn’t start practice. Choose ${action} to try again.`);
      cardLadderLog.noticeShown({ itemMode: body.mode, reason: 'practice-start-failed', status: out?.status ?? null });
    }
    onPractice(out);
  };
  const choose = (mode) => {
    if (busy) return;
    setNotice(null);
    const name = HELP_MODES.has(mode) ? 'help' : { flashcards: 'front', drill: 'pick' }[mode];
    if (name) {
      setView({ name, mode });
    } else {
      start({ mode });
    }
  };
  const back = () => {
    if (busy) return;
    setNotice(null);
    setView({ name: 'menu', from: view.mode });
  };

  // Every action has a key: modes by digit, My words the next digit, Done on
  // Space/Enter (the forward action), Back on Backspace.
  const finish = () => { if (!busy) onExit(); };
  const wordsKey = String(modes.length + 1);
  const toWords = () => {
    if (busy) return;
    setNotice(null);
    setView({ name: 'words', mode: 'words' });
  };
  // Learn more words (ruling 2026-09-23: never block extra learning) — offered
  // while the server says new words remain (`item.learnMore`), on the digit
  // after My words.
  const canLearnMore = Number(item.learnMore) > 0 && typeof onLearnMore === 'function';
  const learnKey = String(modes.length + 2);
  const learnMore = () => { if (!busy && canLearnMore) onLearnMore('menu'); };
  // This week's dictation (spec 2026-11-06), on D while words are left.
  const offer = typeof onDictation === 'function' ? dictationOffer(dictation) : null;
  const drill = offer?.kind === 'drill' ? () => { if (!busy) onDictation('menu'); }
    : offer?.kind === 'ready' ? () => { if (!busy) onDictation('menu', { review: true }); } : null;
  let keys = {};
  if (view.name === 'menu') {
    keys = {
      ...Object.fromEntries(modes.map((mode, i) => [String(i + 1), () => choose(mode)])), [wordsKey]: toWords,
      ...(canLearnMore ? { [learnKey]: learnMore } : {}), ...(drill ? { d: drill } : {}), ' ': finish, enter: finish,
    };
  }
  else if (view.name === 'help') keys = { ...Object.fromEntries(helpOptions(view.mode).flatMap((help, i) => (locked(view.mode, help) ? [] : [[String(i + 1), () => start({ mode: view.mode, help })]]))), backspace: back };
  else if (view.name === 'front') keys = { 1: () => start({ mode: 'flashcards', frontSide: 'term' }), 2: () => start({ mode: 'flashcards', frontSide: 'gloss' }), backspace: back };
  useCardLadderKeys(keys, { enabled: view.name === 'menu' || view.name === 'help' || view.name === 'front' });

  const feedback = busy
    ? <p className="wl-menu__status" role="status">Starting practice · {startingLabel}</p>
    : notice && <p className="wl-menu__status wl-menu__status--error" role="alert">{notice}</p>;

  if (view.name === 'words' || view.name === 'pick') {
    return (
      <WordsItem
        api={api} sittingId={sittingId} userId={userId} deckId={deckId} langs={langs}
        headingRef={heading} pick={view.name === 'pick'} busy={busy} launchNotice={notice} onBack={back}
        onDrill={(chosen) => start({ mode: 'drill', filter: 'chosen', chosen })}
      />
    );
  }
  if (view.name === 'help' || view.name === 'front') {
    const help = view.name === 'help';
    return (
      <section className="wl-item wl-menu" aria-label="Practice">
        <h2 className="wl-menu__title" tabIndex={-1} ref={heading}>{help ? LABELS[view.mode] : 'Flashcards — which side first?'}</h2>
        <div className="wl-menu__grid wl-menu__grid--two">
          {help ? (
            helpOptions(view.mode).map((help, i) => (locked(view.mode, help) ? (
              <div key={String(help)} className="wl-menu__locked">
                <SchoolButton variant="secondary" density="compact" disabled aria-describedby={lockedNoteId}>Without help</SchoolButton>
                <p id={lockedNoteId} className="wl-menu__note">Recognize and match words to unlock writing without help.</p>
              </div>
            ) : (
              <SchoolButton key={String(help)} variant="secondary" density="compact" keyHint={String(i + 1)} aria-disabled={busy || undefined} onClick={() => start({ mode: view.mode, help })}>
                {help ? 'With help' : 'Without help'}
              </SchoolButton>
            )))
          ) : (
            <>
              <SchoolButton variant="secondary" density="compact" keyHint="1" aria-disabled={busy || undefined} onClick={() => start({ mode: 'flashcards', frontSide: 'term' })}>Word first</SchoolButton>
              <SchoolButton variant="secondary" density="compact" keyHint="2" aria-disabled={busy || undefined} onClick={() => start({ mode: 'flashcards', frontSide: 'gloss' })}>Meaning first</SchoolButton>
            </>
          )}
        </div>
        {feedback}
        <div className="wl-menu__footer"><SchoolButton variant="secondary" density="compact" keyHint="⌫" aria-disabled={busy || undefined} onClick={back}>Back</SchoolButton></div>
      </section>
    );
  }
  return (<>
    <section className="wl-item wl-menu" aria-label="Practice">
      <div className="wl-menu__heading">
        <h2 className="wl-menu__title" tabIndex={-1} ref={heading}>Practice</h2>
        <SchoolButton variant="secondary" density="compact" keyHint="Space" aria-disabled={busy || undefined} onClick={finish}>
          {resumeToday ? 'Return to cards' : 'Done'}
        </SchoolButton>
      </div>
      <div className="wl-menu__grid">
        {modes.map((mode, i) => (
          <SchoolButton key={mode} ref={view.from === mode ? returnButton : undefined} variant="secondary" density="compact" keyHint={String(i + 1)} aria-disabled={busy || undefined} onClick={() => choose(mode)}>{LABELS[mode]}</SchoolButton>
        ))}
      </div>
      <div className="wl-menu__utilities" role="group" aria-label="Word list and extra study">
        <SchoolButton ref={view.from === 'words' ? returnButton : undefined} variant="secondary" density="compact" keyHint={wordsKey} aria-disabled={busy || undefined} onClick={toWords}>My words</SchoolButton>
        {canLearnMore && <SchoolButton variant="secondary" density="compact" keyHint={learnKey} aria-disabled={busy || undefined} onClick={learnMore}>Learn more words</SchoolButton>}
        {drill && <SchoolButton variant="secondary" density="compact" keyHint="D" aria-disabled={busy || undefined} onClick={drill}>{offer.kind === 'ready' ? offer.action : offer.text}</SchoolButton>}
      </div>
      {offer?.kind === 'note' && <p className="wl-menu__note" role="status">{offer.text}</p>}
      {feedback}
    </section>
    {assessment}
  </>);
}
