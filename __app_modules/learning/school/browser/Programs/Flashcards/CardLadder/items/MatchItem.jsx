import { useEffect, useMemo, useRef, useState } from 'react';
import { TouchButton } from "../../../../../../../../frontend/src/lib/ui/index.js";
import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import { FitText } from "../FitText.jsx";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { cardLadderLog } from "../cardLadderLog.js";

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/**
 * The server sends the board's pairs PRE-JOINED (each pair carries its own
 * right side), so rendering the right column in pair order would put every
 * answer beside its term. This shuffles it independently — seeded by the item
 * id, so a re-render never reshuffles — and never leaves it in pair order
 * (a pair or two may still land level by chance, as with any shuffle).
 */
export function shuffledRight(pairs, seed) {
  const order = pairs.map((_, i) => i);
  let s = hash(String(seed)) || 1;
  for (let i = order.length - 1; i > 0; i -= 1) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = s % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (order.length > 1 && order.every((v, i) => v === i)) {
    // Came out in pair order — every answer beside its term: rotate by one.
    return pairs.map((_, i) => (i + 1) % pairs.length);
  }
  return order;
}

function RightFace({ pair, resolveAssetUrl, lang, compact }) {
  const [failed, setFailed] = useState(false);
  const { right } = pair;
  if (right?.type === 'image' && right.image && !failed) {
    return <img className="wl-match__picture" src={resolveAssetUrl(right.image)} alt={right.text ?? ''} onError={() => setFailed(true)} />;
  }
  return compact
    ? <span className="wl-match__text" lang={lang}>{right?.text ?? ''}</span>
    : <FitText role="choice" text={right?.text ?? ''} lang={lang} />;
}

/**
 * 2.3 match (practice run or drill step): Korean terms on the left, pictures or
 * English on the right. Tap a term, then its partner; a right pair locks, a
 * wrong meaning stays marked until the learner makes another choice. Client-side only — nothing is graded — and Next sends
 * `{done:true}` once every pair is locked.
 *
 * Keyboard: the active column carries digit hints. With
 * no word selected, digit n selects row n on the LEFT; with one selected,
 * digit n answers with row n on the RIGHT.
 */
export default function MatchItem({ item, langs, resolveAssetUrl, onRespond, busy = false, saveFailed = false }) {
  const pairs = item.board?.pairs ?? [];
  const order = useMemo(() => shuffledRight(pairs, item.id), [item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [selected, setSelected] = useState(null);
  const [matched, setMatched] = useState(() => new Set());
  const [wrong, setWrong] = useState(null);
  const misses = useRef(0);
  const startedAt = useRef(Date.now());
  const boardRef = useRef(null);
  const [scrollable, setScrollable] = useState(false);

  const longBoard = pairs.length > 4;
  const selectedWord = pairs.find((pair) => pair.wordId === selected);
  const complete = pairs.length > 0 && matched.size === pairs.length;
  const displayedMeanings = complete ? pairs : order.map((index) => pairs[index]);
  useEffect(() => {
    const board = boardRef.current;
    if (!longBoard || !board) return undefined;
    const measure = () => setScrollable(board.scrollHeight > board.clientHeight + 3);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    return () => observer.disconnect();
  }, [longBoard, complete, saveFailed]);


  const pickRight = (wordId) => {
    if (selected === null || matched.has(wordId)) return;
    if (wordId === selected) {
      const next = new Set(matched); next.add(wordId);
      setMatched(next); setSelected(null); setWrong(null);
      if (next.size === pairs.length) {
        cardLadderLog.matchCompleted({ itemId: item.id, ms: Date.now() - startedAt.current, misses: misses.current, pairs: pairs.length });
      }
      return;
    }
    misses.current += 1;
    setWrong(wordId);
  };
  const pickLeft = (wordId) => {
    if (matched.has(wordId)) return;
    setSelected(wordId);
    setWrong(null);
  };
  const finish = () => { if (complete && !busy) onRespond({ done: true }); };
  const digitKeys = {};
  pairs.slice(0, 9).forEach((_, row) => {
    digitKeys[String(row + 1)] = () => {
      if (complete) return;
      if (selected === null) pickLeft(pairs[row].wordId);
      else if (order[row] !== undefined) pickRight(pairs[order[row]].wordId);
    };
  });
  useCardLadderKeys({ ...digitKeys, ' ': finish, enter: finish });
  const hint = (row) => (row < 9 ? String(row + 1) : null);

  const state = (wordId, side) => {
    if (matched.has(wordId)) return 'is-matched';
    if (side === 'left' && selected === wordId) return 'is-selected';
    if (side === 'right' && wrong === wordId) return 'is-wrong';
    return '';
  };
  return (
    <section className={longBoard ? "wl-item wl-match wl-match--long" : "wl-item wl-match"} aria-label="Match">
      <div className="wl-match__status" role="status">
        <p className="wl-match__instruction" data-retry={wrong !== null}>
          {complete ? 'All pairs matched.' : selectedWord
            ? <>{wrong !== null ? 'Try another meaning for ' : 'Choose a meaning for '}<strong lang={langs.target}>{selectedWord.term}</strong>.</>
            : 'Choose a word.'}
        </p>
        {!complete && <span className="wl-match__count">{matched.size} of {pairs.length} matched</span>}
        {scrollable && <span className="wl-match__scroll-note">Scroll to see all pairs</span>}
      </div>
      <div className="wl-match__board" ref={boardRef} tabIndex={longBoard ? 0 : undefined} role={longBoard ? "region" : undefined} aria-label={longBoard ? "Matching board" : undefined}>
        <div className="wl-match__column" role="group" aria-label="Words">
          <h3>Words</h3>
          {pairs.map((pair, row) => (
            <TouchButton
              key={pair.wordId}
              variant="choice"
              keyHint={selected === null && !matched.has(pair.wordId) ? hint(row) : null}
              lang={langs.target}
              className={state(pair.wordId, 'left')}
              aria-pressed={selected === pair.wordId}
              disabled={matched.has(pair.wordId)}
              onClick={() => pickLeft(pair.wordId)}
            >
              {matched.has(pair.wordId) && <span className="wl-match__mark" aria-hidden="true">✓</span>}
              {longBoard
                ? <span className="wl-match__text" lang={langs.target}>{pair.term}</span>
                : <FitText role="choice" text={pair.term} lang={langs.target} />}
            </TouchButton>
          ))}
        </div>
        <div className="wl-match__column" role="group" aria-label="Meanings">
          <h3>Meanings</h3>
          {displayedMeanings.map((pair, row) => (
            <TouchButton
              key={pair.wordId}
              variant="choice"
              keyHint={selected !== null && !matched.has(pair.wordId) ? hint(row) : null}
              lang={langs.anchor}
              className={state(pair.wordId, 'right')}
              disabled={matched.has(pair.wordId)}
              onClick={() => pickRight(pair.wordId)}
            >
              {(matched.has(pair.wordId) || wrong === pair.wordId) && (
                <span className="wl-match__mark" aria-hidden="true">{wrong === pair.wordId ? '×' : '✓'}</span>
              )}
              <RightFace pair={pair} resolveAssetUrl={resolveAssetUrl} lang={langs.anchor} compact={longBoard} />
            </TouchButton>
          ))}
        </div>
      </div>
      {complete && !saveFailed && <SchoolButton className="wl-drill__forward" density="compact" keyHint="Space" disabled={busy} onClick={finish}>Next</SchoolButton>}
    </section>
  );
}
