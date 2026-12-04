import { useEffect, useId, useRef, useState } from 'react';
import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import { playClip } from "../cardLadderAudio.js";
import { useCardLadderKeys } from "../useCardLadderKeys.js";
import { cardLadderLog } from "../cardLadderLog.js";
import { currentInput } from "../inputVia.js";
import AnchorCue, { anchorCueAudio } from "./AnchorCue.jsx";

/**
 * Drill step "tiles" (pick-spelling): the cue, and the term's syllables plus
 * two decoys as tiles. Tap a tile to append it to the answer row; tap an
 * answer tile to take it back. Check sends `{tiles}` in the tapped order.
 *
 * The item never carries the term. A miss comes back as a retry
 * (`result.correct === false`, same item): "Not quite", and after the second
 * miss the server's `result.answer` shows the spelling. `pending` = the
 * server has moved on (a match, or the third try), so the verdict waits for Next.
 *
 * Don't know (\\) sends an empty spelling: the server ends the step at once
 * with the word, held like a third miss — never tap random tiles to get past
 * it (owner, 2026-11-03).
 */
export default function TilesItem({ item, langs, resolveAssetUrl, onRespond, result = null, pending = false, onContinue, busy = false, saveFailed = false }) {
  const tiles = item.tiles ?? [];
  const [answer, setAnswer] = useState([]); // indexes into `tiles` (syllables can repeat)
  const glossAudio = item.assets?.glossAudio ? resolveAssetUrl(item.assets.glossAudio) : null;
  useEffect(() => {
    if (item.cue?.type === 'audio' && glossAudio) playClip(glossAudio, 'gloss', { trigger: 'auto' });
  }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // A retry starts from an empty row.
  useEffect(() => { if (result && result.correct === false && !pending) setAnswer([]); }, [result, pending]);

  const locked = busy || pending || saveFailed;
  // For showme.used `ms`: time since this item appeared.
  const shownAtRef = useRef(Date.now());
  useEffect(() => { shownAtRef.current = Date.now(); }, [item.id]);
  const add = (index) => { if (!locked && !answer.includes(index)) setAnswer((a) => [...a, index]); };
  const remove = (at) => { if (!locked) setAnswer((a) => a.filter((_, i) => i !== at)); };
  const answerLabel = useId();
  const check = () => { if (!locked && answer.length) onRespond({ tiles: answer.map((i) => tiles[i]) }); };
  const dontKnow = () => {
    if (locked) return;
    cardLadderLog.showMeUsed({ itemId: item.id, mode: 'tiles', label: "Don't know", via: currentInput(), ms: Date.now() - shownAtRef.current });
    onRespond({ tiles: [] });
  };

  // F2 = hear the audio cue again (only when there is one).
  const cueClip = anchorCueAudio(item, resolveAssetUrl);
  const hearKeys = cueClip ? { f2: () => playClip(cueClip, 'gloss') } : {};
  useCardLadderKeys(pending
    ? { ' ': onContinue, enter: onContinue, ...hearKeys }
    : {
      enter: check,
      '\\': dontKnow,
      ...hearKeys,
      backspace: () => remove(answer.length - 1),
      ...Object.fromEntries(tiles.map((_, i) => [String(i + 1), () => add(i)])),
    });

  return (
    <section className="wl-item wl-tiles" aria-label="Spell it">
      <h2 className="wl-instruction">Spell the word</h2>
      <div className="wl-prompt">
        <AnchorCue item={item} resolveAssetUrl={resolveAssetUrl} lang={langs.anchor} />
      </div>
      {result && (
        <p className="wl-tiles__verdict" data-correct={result.correct} role="status">
          {result.correct && 'Right!'}
          {!result.correct && !result.answer && 'Not quite. Choose tiles and try again.'}
          {!result.correct && result.answer && (pending
            ? <><span>The word is</span> <strong lang={langs.target}>{result.answer}</strong></>
            : <>Build <strong lang={langs.target}>{result.answer}</strong> with the tiles.</>)}
        </p>
      )}
      {((!pending && !saveFailed) || answer.length > 0) && (
        <div className="wl-tiles__response" role="group" aria-labelledby={answerLabel}>
          <h3 id={answerLabel}>Your answer</h3>
          <div className="wl-tiles__answer">
            {answer.length === 0 && <span>Choose tiles below</span>}
            {locked && answer.length > 0 && (
              <span className="wl-tiles__kept" lang={langs.target}>{answer.map((index) => tiles[index]).join('')}</span>
            )}
            {!locked && answer.map((index, at) => (
              <SchoolButton key={index} variant="secondary" density="compact"
                aria-label={`Remove ${tiles[index]}`} onClick={() => remove(at)}>
                <span lang={langs.target}>{tiles[index]}</span> <span aria-hidden="true">×</span>
              </SchoolButton>
            ))}
          </div>
        </div>
      )}
      {!pending && !saveFailed && (
        <div className="wl-tiles__pool" role="group" aria-label="Tiles">
          {tiles.map((tile, i) => (
            <SchoolButton key={`${tile}-${i}`} variant="secondary" density="compact"
              keyHint={String(i + 1)} lang={langs.target}
              className={answer.includes(i) ? 'is-used' : ''}
              disabled={locked || answer.includes(i)} onClick={() => add(i)}>
              {tile}
            </SchoolButton>
          ))}
        </div>
      )}
      {!pending && !saveFailed && (
        <div className="wl-controls">
          <SchoolButton variant="secondary" density="compact" keyHint={'\\'} disabled={busy} onClick={dontKnow}>Don&apos;t know</SchoolButton>
          <SchoolButton className="wl-drill__forward" density="compact" keyHint="Enter" disabled={busy || !answer.length} onClick={check}>Check</SchoolButton>
        </div>
      )}
      {pending && <SchoolButton className="wl-drill__forward" density="compact" keyHint="Space" onClick={onContinue}>Next</SchoolButton>}
    </section>
  );
}
