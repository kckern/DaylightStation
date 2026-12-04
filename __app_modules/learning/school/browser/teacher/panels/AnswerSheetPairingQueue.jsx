import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { useState } from 'react';

import { useTeacherWrite } from "../useTeacherWrite.js";
import { humanDateTime } from "../teacherDates.js";

function Identicon({ icon }) {
  if (!Array.isArray(icon?.cells)) return null;
  return (
    <span className="answer-sheet-identicon" aria-label={`Answer-sheet symbol ${icon.version}`}>
      {icon.cells.map((filled, index) => (
        <span key={index} className={filled ? 'answer-sheet-identicon__cell answer-sheet-identicon__cell--on' : 'answer-sheet-identicon__cell'} />
      ))}
    </span>
  );
}

const marksText = (rows) => (rows ?? []).map((row) => (
  `${row.row}: ${row.marks?.length ? row.marks.join('+') : 'blank'}`
)).join(' · ');

// Why the scan was held, in words. The codes are `ResolveCardScan`'s
// (`multiple-delivered-live-answer-sheets` / `activity-on-historical-answer-sheet`).
const REASON_COPY = {
  'multiple-delivered-live-answer-sheets': 'Two answer sheets were out at once, so the scan could belong to either',
  'activity-on-historical-answer-sheet': 'This answer sheet had already been replaced by a newer one',
};
const reasonCopy = (reason) => REASON_COPY[reason] ?? 'The scan could not be matched to one worksheet';
const when = (value) => humanDateTime(value) ?? 'at an unknown time';

export default function AnswerSheetPairingQueue({ kids = [] }) {
  const schoolApi = useSchoolApi();
  const nameFor = (id) => kids.find((kid) => kid.id === id)?.name ?? id ?? 'Unknown learner';
  const { run, busy, errors } = useTeacherWrite({ panel: 'answer-sheet-pairing' });
  const [items, setItems] = useState(null);

  const load = () => run('load', ({ actorId }) => schoolApi.answerSheetReviews({ reviewerId: actorId }), {
    onSuccess: (data) => setItems(data.items ?? []),
  });
  const resolve = (held, action, targetRecordId = null) => {
    const key = `${held.heldScanId}:${action}:${targetRecordId ?? 'none'}`;
    run(key, ({ actorId }) => schoolApi.resolveAnswerSheetReview(held.heldScanId, {
      action,
      targetRecordId,
      reviewerId: actorId,
      idempotencyKey: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${key}`,
    }), { onSuccess: () => setItems((current) => current.filter((item) => item.heldScanId !== held.heldScanId)) });
  };

  if (items === null) {
    return (
      <section className="answer-sheet-pairing">
        <p>Match scans that could belong to more than one worksheet.</p>
        <SchoolButton variant="secondary" density="compact" type="button" disabled={busy === 'load'} onClick={load}>Open answer-sheet reviews</SchoolButton>
        {errors.load && <p className="teacher-panel__error">{errors.load}</p>}
      </section>
    );
  }
  if (!items.length) return <p>There are no answer-sheet pairings to check.</p>;

  return (
    <div className="answer-sheet-pairing">
      {items.map((held) => {
        const redoKey = `${held.heldScanId}:redo:none`;
        const rowNumbers = (held.evidence.rawRows ?? []).map(row => row.row).filter(Number.isInteger);
        const first = Math.min(...rowNumbers), last = Math.max(...rowNumbers);
        const candidates = held.evidence.candidateWorksheets.map(candidate => {
          const sameCard = candidate.cardId === held.evidence.rawCardId;
          const action = sameCard ? 'confirm' : 'reassign';
          const countMatches = rowNumbers.length > 0 && last - first === candidate.rowRange.end - candidate.rowRange.start;
          return { candidate, action, sameCard, countMatches, key: `${held.heldScanId}:${action}:${candidate.recordId}` };
        });
        return (
        <article key={held.heldScanId} className="answer-sheet-pairing__case">
          <header>
            <h3>{nameFor(held.evidence.learnerId)}</h3>
            <p>{reasonCopy(held.evidence.reason)} · scanned {when(held.createdAt)}</p>
            <p><strong>Original marks:</strong> {marksText(held.evidence.rawRows)}</p>
          </header>
          <div className="answer-sheet-pairing__candidates">
            {candidates.map(({ candidate, sameCard, countMatches }) => (
              <section key={candidate.recordId} className="answer-sheet-pairing__candidate">
                <Identicon icon={candidate.identicon} />
                <div>
                  <h4>{candidate.title}</h4>
                  <p>Student No. {candidate.cardId} · rows {candidate.rowRange.start}–{candidate.rowRange.end}</p>
                  <p>Printed {when(candidate.renderedAt)}</p>
                  <p className="answer-sheet-pairing__match">
                    {sameCard ? 'Matches scanned student number. Keeps the original row numbers.'
                      : countMatches ? `Move rows ${first}–${last} to rows ${candidate.rowRange.start}–${candidate.rowRange.end} in order.`
                      : 'The row counts do not match for reassignment.'}
                  </p>
                </div>
              </section>
            ))}
          </div>
          <div className="answer-sheet-pairing__decisions">
            {candidates.filter(choice => choice.sameCard || choice.countMatches).map(({ candidate, action, key }) => (
              <div key={key}>
                <p>Use: {candidate.title}</p>
                <SchoolButton variant="secondary" density="compact" type="button" disabled={Boolean(busy)} onClick={() => resolve(held, action, candidate.recordId)}>
                  {action === 'confirm' ? 'Confirm this worksheet' : 'Reassign marks here'}
                </SchoolButton>
                {errors[key] && <p className="teacher-panel__error" role="alert">{errors[key]}</p>}
              </div>
            ))}
          </div>
          <SchoolButton variant="plain" density="compact" type="button" disabled={Boolean(busy)} onClick={() => resolve(held, 'redo')}>Redo without a grade</SchoolButton>
          {errors[redoKey] && <p className="teacher-panel__error">{errors[redoKey]}</p>}
        </article>
        );
      })}
    </div>
  );
}
