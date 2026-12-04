import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolDialogFrame } from '../portal/SchoolDialogFrame.jsx';
import { useSchoolProfile } from '../identity/SchoolProfileContext.jsx';

const ASSESSMENTS = [['not_yet', 'Not yet'], ['uncertain', 'Unsure'], ['ready', 'Ready']];
const STRATEGIES = [['checked-work', 'Checked my work'], ['used-example', 'Used an example'], ['asked-why', 'Asked why']];

/** Optional, score-independent reflection usable after any learning module. */
export default function LearningReflectionPrompt({ activity, learning = {}, onDone, continueLabel = 'Continue lesson', continueVariant = 'primary' }) {
  const { currentUser } = useSchoolProfile();
  const observationId = `web:${activity.sessionId ?? activity.id}:self-reflection`;
  const learnerId = currentUser?.id;
  return (
    <ReflectionActions key={JSON.stringify([learnerId, observationId])} learnerId={learnerId}
      observationId={observationId} activity={activity} learning={learning} onDone={onDone} continueLabel={continueLabel} continueVariant={continueVariant} />
  );
}

function ReflectionActions({ learnerId, observationId, activity, learning, onDone, continueLabel, continueVariant }) {
  const schoolApi = useSchoolApi();
  const titleId = useId();
  const triggerRef = useRef(null);
  const saveRef = useRef(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [open, setOpen] = useState(false);
  const [selfAssessment, setSelfAssessment] = useState(null);
  const [confidence, setConfidence] = useState(null);
  const [strategyIds, setStrategyIds] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const hasAnswers = selfAssessment !== null || confidence !== null || strategyIds.length > 0;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (error && open) saveRef.current?.focus({ preventScroll: true });
  }, [error, open]);

  const close = () => {
    if (!inFlight.current) setOpen(false);
  };

  const toggleStrategy = (id) => setStrategyIds(current => (
    current.includes(id) ? current.filter(value => value !== id) : [...current, id]
  ));

  const save = async () => {
    if (!hasAnswers || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(false);
    let response;
    try {
      response = await schoolApi.recordReflection({
        observationId, learnerId, activity, learning,
        selfRegulation: {
          phase: 'self_reflection',
          ...(selfAssessment ? { selfAssessment } : {}),
          ...(confidence !== null ? { confidence } : {}),
          strategyIds,
        },
      });
    } catch {
      response = null;
    }
    inFlight.current = false;
    if (!mounted.current) return;
    setSaving(false);
    if (response?.ok) onDone();
    else setError(true);
  };

  const continueButton = <SchoolButton variant={continueVariant} density="compact" onClick={onDone}>{continueLabel}</SchoolButton>;
  return (
    <>
      <div className="school-reflection__actions">
        {continueVariant === 'primary' && continueButton}
        {learnerId && (
          <SchoolButton ref={triggerRef} variant="secondary" density="compact" onClick={() => setOpen(true)}>
            Reflect on my work
          </SchoolButton>
        )}
        {continueVariant !== 'primary' && continueButton}
      </div>
      {open && <SchoolDialogFrame title="Reflect on your work" description="Answer any question."
        className="school-reflection-dialog" returnFocusRef={triggerRef} onClose={close} closeDisabled={saving}
        feedback={error ? <span className="school-reflection__error" role="alert">
          <strong>Couldn’t save your reflection.</strong> Your choices are still here.
        </span> : undefined}
        actions={<>
          <SchoolButton variant="plain" density="compact" onClick={onDone} disabled={saving}>{error ? 'Leave unsaved' : 'Skip'}</SchoolButton>
          <SchoolButton ref={saveRef} density="compact" onClick={save} disabled={saving || !hasAnswers}>
            {saving ? 'Saving…' : error ? 'Try saving again' : 'Save and continue'}
          </SchoolButton>
        </>}
      >
        <div className="school-reflection" aria-busy={saving}>
          <div className="school-reflection__group" role="group" aria-labelledby={`${titleId}-ready`}>
            <p id={`${titleId}-ready`}>Ready to try again?</p>
            <div className="school-reflection__choices">
              {ASSESSMENTS.map(([id, label]) => (
                <SchoolButton variant="secondary" density="compact" key={id} disabled={saving}
                  aria-pressed={selfAssessment === id} onClick={() => setSelfAssessment(id)}>{label}</SchoolButton>
              ))}
            </div>
          </div>
          <div className="school-reflection__group" role="group" aria-labelledby={`${titleId}-confidence`}>
            <p id={`${titleId}-confidence`}>How confident are you?</p>
            <div className="school-reflection__scale">
              {[1, 2, 3, 4, 5].map(value => (
                <SchoolButton variant="secondary" density="compact" key={value} disabled={saving}
                  aria-pressed={confidence === value} onClick={() => setConfidence(value)}>{value}</SchoolButton>
              ))}
            </div>
            <div className="school-reflection__scale-labels"><span>Not confident</span><span>Very confident</span></div>
          </div>
          <div className="school-reflection__group" role="group" aria-labelledby={`${titleId}-strategies`}>
            <p id={`${titleId}-strategies`}>What helped?</p>
            <div className="school-reflection__choices school-reflection__choices--strategies">
              {STRATEGIES.map(([id, label]) => (
                <SchoolButton variant="secondary" density="compact" key={id} disabled={saving}
                  aria-pressed={strategyIds.includes(id)} onClick={() => toggleStrategy(id)}>{label}</SchoolButton>
              ))}
            </div>
          </div>
        </div>
      </SchoolDialogFrame>}
    </>
  );
}
