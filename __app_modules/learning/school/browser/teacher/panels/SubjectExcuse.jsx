import { useState } from 'react';
import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { useTeacherWrite } from '../useTeacherWrite.js';

/**
 * "Not today" for one subject: excused or a substitute activity. The day can
 * still go green; the work stays where it is. Today only, and undoable.
 */
export default function SubjectExcuse({ learnerId, subject, excused, onChanged }) {
  const schoolApi = useSchoolApi();
  const { run, busy, errors } = useTeacherWrite({ panel: 'subject-excuse' });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const programId = `subject:${subject}`;
  const done = () => { setOpen(false); setReason(''); onChanged?.(); };

  const grant = () => run('grant', ({ actorId }) => schoolApi.grantProgramDayBypass({
    learnerId, programId, reason, decidedBy: actorId,
  }), { onSuccess: done });

  const undo = () => run('undo', async ({ actorId }) => {
    const read = await schoolApi.programDayBypasses(learnerId);
    const active = (read.data?.active ?? []).filter((row) => row.programId === programId);
    // The ledger lists every unretracted day; the newest is today's.
    const latest = active[active.length - 1];
    if (!latest) return read;
    return schoolApi.retractProgramDayBypass(latest.bypassId, { reason: 'Undone from Today', retractedBy: actorId });
  }, { onSuccess: done });

  return (
    <span className="teacher-lesson-card__excuse">
      {excused && (
        <SchoolButton variant="plain" type="button" className="teacher-btn teacher-btn--quiet" disabled={Boolean(busy)} onClick={undo}>Undo excuse</SchoolButton>
      )}
      {!excused && !open && (
        <SchoolButton variant="plain" type="button" className="teacher-btn teacher-btn--quiet" onClick={() => setOpen(true)}>Excuse for today</SchoolButton>
      )}
      {!excused && open && (
        <>
          <input aria-label="Why is this excused today?" placeholder="Why? e.g. did something else" value={reason} onChange={(e) => setReason(e.target.value)} />
          <SchoolButton variant="plain" type="button" className="teacher-btn teacher-btn--quiet" disabled={Boolean(busy) || !reason.trim()} onClick={grant}>Excuse</SchoolButton>
          <SchoolButton variant="plain" type="button" className="teacher-btn teacher-btn--quiet" onClick={() => setOpen(false)}>Cancel</SchoolButton>
        </>
      )}
      {(errors.grant || errors.undo) && <span className="teacher-panel__error">{errors.grant ?? errors.undo}</span>}
    </span>
  );
}
