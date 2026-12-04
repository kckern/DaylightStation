import { SchoolButton } from '../../../portal/SchoolButton.jsx';
import { useEffect, useRef } from 'react';
import './PracticeAssessmentPanel.scss';

const STAGE_COPY = {
  quiz_ready: 'Your quiz is ready to print.',
  retry_ready: 'Your retry is ready to print.',
  quiz_issued: 'Your quiz is waiting to be graded.',
  review: 'Study the missed skills, then pass both card checks to unlock your short retry.',
  completed: 'Lesson complete',
};

const PRINT_LABELS = { quiz_ready: 'Print quiz', retry_ready: 'Print retry', quiz_issued: 'Reprint quiz' };

export default function PracticeAssessmentPanel({ progress, busy = false, printing = false, reviewing = false, onPrint, onReview, notice = null,
  readState = null, onRefresh, refreshRef, headingRef, actionRef: forwardedActionRef, compact = false, primary = false }) {
  const localActionRef = useRef(null);
  const actionRef = forwardedActionRef ?? localActionRef;
  useEffect(() => {
    if (notice?.tone === 'error' && !busy && document.activeElement === document.body) {
      actionRef.current?.focus();
    }
  }, [actionRef, busy, notice]);
  if (!progress?.stage && !readState) return notice ? <p className="wl-assessment__status" role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p> : null;
  const { stage, resolvedQuestionIds = [], totalQuestions = 0 } = progress ?? {};
  const paused = progress?.access?.allowed === false;
  const message = stage === 'locked' ? progress.message ?? 'This lesson is not ready.' : STAGE_COPY[stage];
  const activeNotice = (notice?.source === 'print' && !PRINT_LABELS[stage]) || (notice?.source === 'review' && stage !== 'review') ? null : notice;
  const readMessage = readState === 'checking' ? 'Checking lesson assessment progress…' : 'Couldn’t check lesson assessment progress.';
  if (compact) {
    const status = activeNotice?.text ?? (readState ? readMessage : paused ? progress.access.reason ?? 'This lesson is paused.' : message);
    return status ? <p className="wl-assessment__status" role="status">{status}</p> : null;
  }

  const printRetry = activeNotice?.source === 'print' && activeNotice.tone === 'error';
  const sending = printing && !activeNotice;
  const actionLabel = stage === 'review' ? (activeNotice?.source === 'review' ? 'Retry missed-skills review' : 'Review missed skills')
    : printRetry ? 'Try printing again' : PRINT_LABELS[stage];
  return (
    <section className="wl-assessment" aria-label="Lesson assessment">
      <div className="wl-assessment__details">
        <h2 ref={headingRef} tabIndex={-1} onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
        }}>Lesson assessment</h2>
        {!readState && !sending && !reviewing && activeNotice?.source !== 'print' && message && <p>{message}</p>}
        {(sending || reviewing || activeNotice) && (
          <p className="wl-assessment__outcome" data-tone={activeNotice?.tone}
            role={activeNotice?.tone === 'error' ? 'alert' : 'status'}>
            {sending ? 'Sending your quiz to the printer…' : reviewing ? 'Opening missed-skills review…' : <>
              {activeNotice.title && <strong>{activeNotice.title}</strong>}
              {activeNotice.text}
            </>}
          </p>
        )}
        {readState && <div className="wl-assessment__refresh">
          <p className="wl-assessment__outcome" data-tone={readState === 'failed' ? 'error' : undefined}
            role={readState === 'failed' ? 'alert' : 'status'}>{readMessage}</p>
          <SchoolButton ref={refreshRef} variant="secondary" density="compact"
            aria-disabled={readState === 'checking' || busy || undefined} onClick={() => {
              if (readState !== 'checking' && !busy) onRefresh?.();
            }}>
            {readState === 'checking' ? 'Checking…' : 'Check assessment again'}
          </SchoolButton>
        </div>}
        {!readState && (stage === 'quiz_ready' || stage === 'retry_ready') && totalQuestions > 0 && resolvedQuestionIds.length === 0 &&
          <p>{totalQuestions} {totalQuestions === 1 ? 'question' : 'questions'}</p>}
        {!readState && stage !== 'completed' && resolvedQuestionIds.length > 0 && <p>{resolvedQuestionIds.length} of {totalQuestions} questions resolved</p>}
        {!readState && stage === 'practice' && <p>{progress.missingCardIds?.length ?? 0} {(progress.missingCardIds?.length ?? 0) === 1 ? 'card still needs' : 'cards still need'} recognition and matching before the quiz.</p>}
        {!readState && stage === 'review' && (progress.feedback?.length ?? 0) > 0 && (
          <ul className="wl-assessment__feedback">
            {progress.feedback.map((f) => <li key={f.questionId}>{f.explanation}</li>)}
          </ul>
        )}
        {!readState && paused && <p>{progress.access.reason ?? 'This lesson is paused.'}</p>}
      </div>
      {!readState && actionLabel && (
        <SchoolButton ref={actionRef} variant={primary ? 'primary' : 'secondary'} density="compact"
          disabled={paused} aria-disabled={busy || undefined} onClick={() => {
            if (!busy && !paused) (stage === 'review' ? onReview : onPrint)?.();
          }}>
          {sending ? 'Printing…' : reviewing ? 'Opening review…' : actionLabel}
        </SchoolButton>
      )}
    </section>
  );
}
