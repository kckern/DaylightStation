import { SchoolButton } from "../../../../portal/SchoolButton.jsx";
import Icon from "../../../../home/icons/Icon.jsx";
import { playClip } from "../cardLadderAudio.js";

const CHEERS = ['Got it!', 'Nice!', 'Yes!'];
/** Right answers in other words than the card's — not a mistake, so never "Close!". */
const OTHER_WORDING = new Set(['synonym', 'reordered', 'variant']);

/** A light, deterministic variation: the same item always cheers the same way. */
export function cheerFor(itemId) {
  const s = String(itemId ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return CHEERS[h % CHEERS.length];
}

/** A judge's note, only when it reads like something said to a child. */
function kidReadable(reason) {
  return typeof reason === 'string' && reason.trim().length > 0 && reason.length <= 80 ? reason.trim() : null;
}

/**
 * The verdict of a graded answer (owner, 2026-09-23: "You said this, but
 * actually it's this — it needs to be much more prominent"). A large card in
 * the main area under the prompt that stays until Next — never in the button
 * row, never shaming:
 *
 *   near    a spelling card's slip (owner, 2026-11-20: dictation is a spelling
 *           test): YELLOW, "So close!", You typed <theirs>, It's spelled <the
 *           word>, Listen. Encouraging, but not credit.
 *   wrong   "Not quite" (red since 2026-11-20: a real miss), You typed <theirs, muted>, The answer
 *           <the correct word, large, in its own lang>, Listen (F2).
 *   right   a short cheer (Got it! / Nice! / Yes!), the word large, Listen;
 *           a near miss (score < 10) adds "Close! It's spelled:" so a typo is
 *           still corrected.
 *   right, other words — the judge's `match` (owner, 2026-11-03: correctness,
 *           not letters): a synonym, a reordering or a valid other spelling is
 *           fully right, so it is never "Close!": "Same meaning! This card
 *           says:" and the card's own wording; another ending or particle that
 *           still passes: "Right word! This card has:".
 *   gaveUp  the child said "Don't know": "Here's the answer", the answer large,
 *           Listen — no "Not quite", no "You typed" (owner, 2026-11-03: not
 *           knowing is fine; the card just comes round again).
 *
 * Announced (role=status, aria-live=polite). Enters with transform/opacity
 * only, on the shared DS keyframes and motion tokens; reduced motion: none.
 */
export default function ResultPanel({
  itemId, correct, score = null, answer, answerLang, typed = null, chosen = null, reason = null, audio = null, audioKind = 'term', gaveUp = false, match = null, near = false,
}) {
  const close = !correct && !gaveUp && near;
  const heading = correct ? cheerFor(itemId) : gaveUp ? "Here's the answer" : close ? 'So close!' : 'Not quite';
  const nearMiss = correct && score != null && score < 10;
  const label = correct
    ? (OTHER_WORDING.has(match) ? 'Same meaning! This card says:' : match === 'other-form' ? 'Right word! This card has:' : nearMiss ? "Close! It's spelled:" : null)
    : gaveUp ? null : close ? "It's spelled:" : 'The answer';
  const note = kidReadable(reason);
  const submitted = !correct && !gaveUp ? typed ?? chosen : null;
  const listen = audio
    ? <SchoolButton variant="secondary" density="compact" keyHint="F2" className="wl-result__listen" onClick={() => playClip(audio, audioKind)}><Icon name="volume" /> Listen</SchoolButton>
    : null;
  return (
    <section
      className={`wl-result ${correct ? 'wl-result--right' : gaveUp ? 'wl-result--revealed' : close ? 'wl-result--near' : 'wl-result--wrong'}`}
      data-testid="wl-result"
      role="status"
      aria-live="polite"
      aria-label={heading}
    >
      <div className="wl-result__head">
        <h3 className="wl-result__heading">{heading}</h3>
        {listen}
      </div>
      <div className="wl-result__comparison" data-paired={Boolean(submitted)}>
        {submitted && (
          <div className="wl-result__row">
            <span className="wl-result__label">{typed ? 'You typed' : 'You chose'}</span>
            <span className="wl-result__typed" lang={answerLang}>{submitted}</span>
          </div>
        )}
        <div className="wl-result__row wl-result__row--answer">
          {label && <span className="wl-result__label">{label}</span>}
          <span className="wl-result__answer" lang={answerLang}>{answer ?? ''}</span>
        </div>
      </div>
      {note && <p className="wl-result__note">{note}</p>}
    </section>
  );
}
