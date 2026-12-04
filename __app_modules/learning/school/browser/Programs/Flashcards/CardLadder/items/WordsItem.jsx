import { useEffect, useId, useRef, useState } from 'react';
import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { cardLadderLog } from "../cardLadderLog.js";

const STATE_LABEL = {
  new: 'New', introduced: 'Just met', notYet: 'Not yet', familiar: 'Familiar', claimed: 'Got it', recognised: 'Recognised', mastered: 'Mastered',
};

/**
 * Ruling 2026-09-23: "Mastered" means signed off by a typed recheck. A word
 * the quiz verified but typing has not yet signed off reads "Recognised".
 * The server's `level` says which; an older server (no `level`) keeps the
 * raw-state label.
 */
function StateChips({ word }) {
  const state = word.state === 'mastered' && word.level === 'recognised' ? 'recognised' : word.state;
  const stars = state === 'mastered' ? Math.max(1, (word.stage ?? 0) + 1) : 0;
  return (
    <span className="wl-words__chips">
      <span className={`wl-chip wl-chip--${state}`}>
        {STATE_LABEL[state] ?? state}
        {stars > 0 && (
          <span className="wl-chip__stars" role="img" aria-label={`stage ${stars}`}>
            {Array.from({ length: stars }, (_, i) => <span key={i} className="wl-chip__star" />)}
          </span>
        )}
      </span>
      {word.tricky && <span className="wl-chip wl-chip--tricky">Tricky</span>}
    </span>
  );
}

/**
 * My words (practice menu): every word the learner can meet, with its ladder
 * state. `pick` mode multi-selects introduced words for a drill ("Drill
 * these"); otherwise it is read-only. `sittingId` always goes along — the test
 * mount reads the sitting's shadow and refuses without it.
 */
export default function WordsItem({ api, sittingId, userId, deckId, langs, pick = false, onBack, onDrill = () => {}, busy = false, launchNotice = null, headingRef = null }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState([]);
  const [cursor, setCursor] = useState(0);
  const retryFocus = useRef(null);
  const emptyMessage = useRef(null);
  const grid = useRef(null);
  const current = result?.api === api && result.userId === userId
    && result.deckId === deckId && result.sittingId === sittingId ? result : null;
  const words = current?.words ?? null;
  const failed = current !== null && words === null;
  const retrying = failed && current.attempt !== attempt;

  useEffect(() => {
    let live = true;
    setChosen([]);
    setCursor(0);
    const finish = (nextWords, status) => {
      if (!live) return;
      setResult({ api, userId, deckId, sittingId, attempt, words: nextWords });
      if (!nextWords) cardLadderLog.wordsFailed({ userId, deckId, sittingId, status });
    };
    (async () => {
      try {
        const { ok, status, data } = await api.words({ userId, deckId, sittingId });
        finish(ok && Array.isArray(data?.words) ? data.words : null, status);
      } catch {
        finish(null, 0);
      }
    })();
    return () => { live = false; };
  }, [api, userId, deckId, sittingId, attempt]);

  useEffect(() => {
    const focus = retryFocus.current;
    if (!words || !focus || focus.api !== api || focus.sittingId !== sittingId
      || focus.deckId !== deckId || focus.userId !== userId) return;
    retryFocus.current = null;
    const target = (pick ? grid.current?.querySelector('button[tabindex="0"]') : grid.current) ?? emptyMessage.current;
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) target.focus();
  }, [api, sittingId, deckId, userId, words, pick]);

  const toggle = (wordId) => {
    if (!busy) setChosen((c) => (c.includes(wordId) ? c.filter((x) => x !== wordId) : [...c, wordId]));
  };
  const back = () => { if (!busy) onBack(); };
  const drill = () => { if (chosen.length && !busy) onDrill(chosen); };
  const list = pick ? (words ?? []).filter((w) => w.state !== 'new') : (words ?? []);
  const at = Math.min(cursor, Math.max(0, list.length - 1));
  const pickerHelpId = useId();
  const move = (by) => {
    if (busy || !list.length) return;
    const target = ((at + by) % list.length + list.length) % list.length;
    setCursor(target);
    if (grid.current?.contains(document.activeElement)) {
      grid.current.children[target]?.querySelector('button')?.focus();
    }
  };
  const moveRow = (direction) => {
    const tracks = grid.current ? getComputedStyle(grid.current).gridTemplateColumns : '';
    const columns = tracks.match(/\b[\d.]+px\b/g)?.length || 4;
    move(direction * columns);
  };
  useCardLadderKeys(pick
    ? {
      enter: drill,
      ' ': () => list[at] && toggle(list[at].wordId),
      arrowright: () => move(1), arrowleft: () => move(-1), arrowdown: () => moveRow(1), arrowup: () => moveRow(-1),
      backspace: back,
    }
    : { ' ': back, enter: back, backspace: back });
  useEffect(() => { grid.current?.querySelector('.is-cursor')?.scrollIntoView?.({ block: 'nearest' }); }, [at, pick]);

  return (
    <section className="wl-item wl-words" aria-label={pick ? 'Pick words' : 'My words'}>
      <div className="wl-words__heading">
        <h2 ref={headingRef} tabIndex={-1} className="wl-words__title">{pick ? 'Pick words to drill' : 'My words'}</h2>
        <SchoolButton variant="secondary" density="compact" keyHint={pick ? '⌫' : 'Space'} aria-disabled={busy || undefined} onClick={back}>Back</SchoolButton>
      </div>
      {pick && list.length > 0 && (
        <div className="wl-words__actions">
          <p className={launchNotice ? 'wl-menu__status wl-menu__status--error' : 'wl-words__selection'}
            role={launchNotice ? 'alert' : 'status'}>
            {launchNotice ? `${launchNotice} ${chosen.length} kept.`
              : busy ? 'Starting drill…' : `${chosen.length} ${chosen.length === 1 ? 'word' : 'words'} selected`}
          </p>
          <SchoolButton className="wl-words__launch" density="compact" keyHint="Enter" disabled={!chosen.length} aria-disabled={busy || undefined} onClick={drill}>Drill these</SchoolButton>
        </div>
      )}
      {failed && (
        <div className="wl-words__state">
          <p className={retrying ? 'wl-menu__status' : 'wl-menu__status wl-menu__status--error'} role={retrying ? 'status' : 'alert'}>
            {retrying ? 'Checking your words…' : 'Couldn’t load your words.'}
          </p>
          <SchoolButton variant="secondary" density="compact" aria-disabled={retrying || undefined} onClick={() => {
            if (retrying) return;
            retryFocus.current = { api, sittingId, deckId, userId };
            setAttempt((value) => value + 1);
          }}>Try again</SchoolButton>
        </div>
      )}
      {!failed && !words && <p className="wl-loading" role="status">Loading words…</p>}
      {words && !list.length && (
        <p ref={emptyMessage} tabIndex={-1} className="wl-words__selection" role="status">
          {pick ? 'Meet some words before you start a drill.' : 'There are no words in this deck yet.'}
        </p>
      )}
      {pick && list.length > 1 && (
        <p id={pickerHelpId} className="wl-words__keys">
          <span className="wl-words__keyboard-help">Arrow keys move. Space selects.</span>
          <span className="wl-words__touch-help">Tap a word to select it.</span>
        </p>
      )}
      {list.length > 0 && (
        <ul className={pick ? "wl-words__grid" : "wl-words__grid wl-words__grid--browse"} ref={grid} tabIndex={pick ? undefined : 0} aria-label={pick ? "Words to choose from" : "Words in this deck"}>
          {list.map((word, index) => (
            <li key={word.wordId} className={pick ? undefined : 'wl-words__word'}>
              {pick ? (
                <SchoolButton
                  variant="secondary"
                  density="compact"
                  aria-disabled={busy || undefined}
                  aria-pressed={chosen.includes(word.wordId)}
                  aria-describedby={list.length > 1 && at === index ? pickerHelpId : undefined}
                  tabIndex={at === index ? 0 : -1}
                  keyHint={at === index ? 'Space' : null}
                  className={`wl-words__word${chosen.includes(word.wordId) ? ' is-selected' : ''}${at === index ? ' is-cursor' : ''}`}
                  onFocus={() => setCursor(index)}
                  onClick={() => toggle(word.wordId)}
                >
                  <span className="wl-words__term" lang={langs.target}>{word.term}</span>
                  <span className="wl-words__gloss" lang={langs.anchor}>{word.gloss}</span>
                </SchoolButton>
              ) : (
                <>
                  <span className="wl-words__label">
                    <span className="wl-words__term" lang={langs.target}>{word.term}</span>
                    <span className="wl-words__gloss" lang={langs.anchor}>{word.gloss}</span>
                  </span>
                  <StateChips word={word} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
