import { SchoolButton } from '../../portal/SchoolButton.jsx';
/** Tap-target multiple choice. The first tap arms a choice and the second tap
 * confirms it; tapping a different choice moves the arm instead. This keeps a
 * stray kiosk tap from becoming an irreversible answer while preserving the
 * same large answer targets. Inert once a verdict exists.
 * After the verdict the child's OWN pick stays marked (advocacy wave 7): a
 * board that only highlights the right answer erases what they actually
 * chose, so the correction teaches nothing. A one-line text verdict says it
 * in words as well as color. */
import { useEffect, useRef, useState } from 'react';

export default function MultipleChoiceItem({
  item, onSubmit, verdict, showVerdict = true, instruction = 'Choose once, then tap it again to answer.',
  confirmLabel = 'tap again', pending = false,
}) {
  // Guards against a double-tap firing onSubmit twice before `verdict` arrives
  // from the network round-trip. A ref (not state) because it must block the
  // second call within the same tick/synchronous burst, before React would
  // ever re-render with updated state.
  const submittedRef = useRef(false);
  const [chosen, setChosen] = useState(null);
  // Reset when the ITEM CHANGES — not on mount. On mount this is a no-op by
  // construction (`chosen` starts null, `submittedRef` starts false), but it is
  // a no-op that RUNS, and passive effects flush after the commit that put
  // these buttons on screen. A tap landing in that gap was silently undone:
  // the arm was wiped and the choice sat unselected. A browser flushes within a
  // frame so no child could hit it, but it made this component's tests fail
  // roughly one run in five, and "the first tap did nothing" is not a state
  // worth leaving reachable.
  const seenItemRef = useRef(item.id);
  useEffect(() => {
    if (seenItemRef.current === item.id) return;
    seenItemRef.current = item.id;
    submittedRef.current = false;
    setChosen(null);
  }, [item.id]);
  const submit = (choice) => {
    if (verdict || pending || submittedRef.current) return;
    if (chosen !== choice) {
      setChosen(choice);
      return;
    }
    submittedRef.current = true;
    onSubmit(choice);
  };
  return (
    <div className="school-item school-item--mc">
      <p className="school-item__prompt">{item.prompt}</p>
      <p className="school-item__choice-hint" aria-hidden={verdict ? true : undefined} role={pending ? 'status' : undefined}>
        {pending ? 'Checking your answer…' : instruction}
      </p>
      <div className="school-item__choices" aria-busy={pending || undefined}>
        {item.choices.map((choice) => {
          const cls = ['school-item__choice'];
          if (verdict) {
            if (choice === verdict.expected) cls.push('school-item__choice--right');
            else if (choice === chosen) cls.push('school-item__choice--chosen-wrong');
            else cls.push('school-item__choice--dim');
          } else if (choice === chosen) {
            cls.push('school-item__choice--armed');
          }
          return (
            <SchoolButton variant="plain" key={choice} type="button" className={cls.join(' ')} disabled={!!verdict}
              aria-pressed={!verdict && choice === chosen}
              onClick={() => submit(choice)}>
              {choice}
              {!verdict && choice === chosen && (
                <span className="school-item__confirm"> — {pending ? 'submitted' : confirmLabel}</span>
              )}
              {verdict && choice === chosen && (
                <span className="school-item__you" aria-hidden="true"> — your pick</span>
              )}
            </SchoolButton>
          );
        })}
      </div>
      {showVerdict && verdict && !verdict.unrecorded && (
        <p className="school-item__verdict" data-testid="mc-verdict">
          {verdict.correct ? 'Right!' : `Not quite — the answer is ${verdict.expected}.`}
        </p>
      )}
    </div>
  );
}
