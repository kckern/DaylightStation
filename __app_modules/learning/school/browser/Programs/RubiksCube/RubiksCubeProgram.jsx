import { SchoolActivityFrame } from '../../portal/SchoolActivityFrame.jsx';
import { useSchoolApi } from '../../runtime/useSchoolApi.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { SchoolSelect } from '../../portal/SchoolSelect.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyMove, COLORS, FACES } from "../../../../../../__capabilities/gaming/portable/rulesets/rubiks-cube/index.mjs";

import "./RubiksCube.scss";

const FACE_LABEL = { U: 'Up', R: 'Right', F: 'Front', D: 'Down', L: 'Left', B: 'Back' };
const FALLBACK_CUBE = Object.fromEntries(FACES.map((face) => [face, Array(9).fill(COLORS[face])]));
const PHYSICAL_COLORS = Object.values(COLORS);

function PhysicalCubeCoach({ physical, packet, busy, onImport, onPacket, onVerify, lesson }) {
  const [faces, setFaces] = useState(() => structuredClone(FALLBACK_CUBE));
  const [faceIndex, setFaceIndex] = useState(0); const [paint, setPaint] = useState(COLORS.U); const [errors, setErrors] = useState([]);
  const errorRef = useRef(null);
  const planRef = useRef(null);
  useEffect(() => { if (errors.length) errorRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [errors]);
  useEffect(() => {
    if (physical?.entered || packet?.status) planRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [physical?.entered, packet?.status]);
  const face = FACES[faceIndex];
  const paintSticker = (index) => { if (index === 4) return; setFaces((old) => ({ ...old, [face]: old[face].map((color, i) => i === index ? paint : color) })); };
  const checkFaces = async (check) => {
    const result = await check(faces);
    setErrors(result?.errors ?? []);
  };
  return <section className="rubiks-cube__physical" aria-labelledby="cube-physical-title">
    <header>
      <h2 id="cube-physical-title">My physical cube</h2>
      <p>Choose a colour, then tap the matching stickers. Keep the centre in place as you enter each face.</p>
    </header>
    <div className="rubiks-cube__physical-entry">
      <p><strong>{FACE_LABEL[face]} face</strong> · Face {faceIndex + 1} of {FACES.length}</p>
      <div className="rubiks-cube__entry-face" role="group" aria-label={`Enter ${FACE_LABEL[face]} face`}>
        {faces[face].map((color, index) => (
          <SchoolButton bare key={index} disabled={index === 4 || busy}
            aria-label={index === 4 ? `${FACE_LABEL[face]} center: ${color}` : `${FACE_LABEL[face]} sticker ${index + 1}: ${color}`}
            onClick={() => paintSticker(index)} style={{ '--sticker': color }}>
            {color[0].toUpperCase()}
          </SchoolButton>
        ))}
      </div>
    </div>
    <div className="rubiks-cube__physical-controls">
      <div className="rubiks-cube__palette" role="group" aria-label="Sticker colour">
        {PHYSICAL_COLORS.map((color) => (
          <SchoolButton bare key={color} aria-pressed={paint === color} onClick={() => setPaint(color)} style={{ '--sticker': color }}>
            {color}
          </SchoolButton>
        ))}
      </div>
      <div className="rubiks-cube__actions">
        <SchoolButton variant="secondary" disabled={faceIndex === 0 || busy} onClick={() => setFaceIndex((value) => value - 1)}>Previous face</SchoolButton>
        <SchoolButton variant="secondary" disabled={faceIndex === FACES.length - 1 || busy} onClick={() => setFaceIndex((value) => value + 1)}>Next face</SchoolButton>
        <SchoolButton variant="primary" disabled={busy} onClick={() => checkFaces(onImport)}>Check my cube</SchoolButton>
      </div>
    </div>
    {errors.length > 0 && <div ref={errorRef} className="rubiks-cube__error" role="alert">
      {errors.map((error) => <p key={error.code}>{error.message}</p>)}
    </div>}
    {physical?.entered && <div ref={planRef} className="rubiks-cube__card">
      {packet ? <>
        <h3>Paper plan</h3>
        {packet.status === 'verified' && <p className="rubiks-cube__notice" role="status">Physical cube verified for this lesson.</p>}
        <ol>{packet.steps.map((step) => (
          <li key={step.number}><strong>{step.title}:</strong> {step.moves.length ? step.moves.join(' ') : step.instruction}</li>
        ))}</ol>
        {packet.status !== 'verified' && <>
          <p>After following the plan, enter the current colours on all six faces to verify your cube.</p>
          <SchoolButton variant="primary" disabled={busy} onClick={() => checkFaces(onVerify)}>Verify my paper plan</SchoolButton>
        </>}
        <SchoolButton variant="plain" disabled={busy} onClick={onPacket}>Make a new paper plan</SchoolButton>
      </> : <>
        <p role="status">Your entered cube is valid.</p>
        <SchoolButton variant="primary" disabled={busy} onClick={onPacket}>Make my paper plan</SchoolButton>
      </>}
    </div>}
    {physical?.verified?.[lesson.id] && packet?.status !== 'verified' &&
      <p className="rubiks-cube__notice" role="status">Physical cube verified for this lesson.</p>}
  </section>;
}

function CubeNet({ cube = FALLBACK_CUBE }) {
  return <div className="rubiks-cube__net" aria-label="Rubik’s Cube net">
    {FACES.map((face) => <div key={face} className={`rubiks-cube__face rubiks-cube__face--${face}`} aria-label={`${FACE_LABEL[face]} face`}>
      {cube[face]?.map((color, index) => <span key={index} className="rubiks-cube__sticker" aria-label={`${FACE_LABEL[face]} sticker ${index + 1}: ${color}`} style={{ '--sticker': color }}>{color[0].toUpperCase()}</span>)}
    </div>)}
  </div>;
}

function TurnControls({ onMove, disabled }) {
  return <div className="rubiks-cube__turns" aria-label="Cube turns">
    {FACES.map((face) => (
      <div key={face} className="rubiks-cube__turn-group" role="group" aria-label={`${FACE_LABEL[face]} face turns`}>
        <b>{FACE_LABEL[face]}</b>
        <div>
          <SchoolButton variant="secondary" disabled={disabled} onClick={() => onMove(face)}>{face}</SchoolButton>
          <SchoolButton variant="secondary" disabled={disabled} onClick={() => onMove(`${face}'`)}>{face}′</SchoolButton>
          <SchoolButton variant="secondary" disabled={disabled} onClick={() => onMove(`${face}2`)}>{face}2</SchoolButton>
        </div>
      </div>
    ))}
  </div>;
}

/** A compact isometric companion view.  It deliberately reads the same face
 * projection as the teaching net; there is no second client-side cube state. */
function CubePerspective({ cube }) {
  return <div className="rubiks-cube__perspective" role="img" aria-label="Three dimensional cube view">
    <div className="rubiks-cube__perspective-cube" aria-hidden="true">
      {['U', 'F', 'R'].map((face) => (
        <div key={face} className={`rubiks-cube__perspective-face rubiks-cube__perspective-face--${face}`}>
          {cube[face]?.map((color, index) => <span key={index} style={{ '--sticker': color }}>{color[0].toUpperCase()}</span>)}
        </div>
      ))}
    </div>
  </div>;
}

function Quiz({ lesson, onAnswer, busy, notice }) {
  const [answers, setAnswers] = useState(() => Array(lesson.questions?.length).fill(null));
  const resultRef = useRef(null);
  useEffect(() => { if (notice) resultRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [notice]);
  return <section className="rubiks-cube__quiz">
    {lesson.questions?.map((question, index) => (
      <fieldset key={index}>
        <legend>{index + 1}. {question.prompt}</legend>
        {question.options.map((option, optionIndex) => (
          <label key={option}>
            <input type="radio" name={`cube-${lesson.id}-${index}`} checked={answers[index] === optionIndex}
              onChange={() => setAnswers((old) => old.map((value, i) => i === index ? optionIndex : value))} />
            {option}
          </label>
        ))}
      </fieldset>
    ))}
    <SchoolButton variant="primary" disabled={busy || answers.some((value) => value === null)} onClick={() => onAnswer(answers)}>
      Check my answers
    </SchoolButton>
    <p ref={resultRef} className="rubiks-cube__notice rubiks-cube__quiz-result" role="status">{notice}</p>
  </section>;
}

export default function RubiksCubeProgram({ userId = null, courseId = 'beginner-v1', cubeGrant = null, onExit }) {
  const schoolApi = useSchoolApi();
  const preview = !userId || !cubeGrant;
  const [data, setData] = useState(null); const [error, setError] = useState(null); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(null); const [show3d, setShow3d] = useState(false); const [showPhysical, setShowPhysical] = useState(false); const [demoCube, setDemoCube] = useState(null); const [demoPlaying, setDemoPlaying] = useState(false); const demoTimer = useRef(null);
  const generation = useRef(0);
  const pending = useRef(false);
  const load = useCallback(async () => {
    const run = ++generation.current;
    pending.current = false;
    setData(null);
    setError(null);
    setBusy(false);
    setNotice(null);
    setShowPhysical(false);
    try {
      const result = preview ? await schoolApi.rubiksCubePreview() : await schoolApi.rubiksCubeOpen({ userId, courseId, grant: cubeGrant });
      if (run !== generation.current) return;
      if (result.ok && result.data?.lesson) setData(result.data);
      else setError(result.status === 403 ? 'This cube course needs a current assignment.' : 'The cube course could not load.');
    } catch {
      if (run === generation.current) setError('The cube course could not load.');
    }
  }, [preview, userId, courseId, cubeGrant, schoolApi]);
  useEffect(() => {
    load();
    return () => { generation.current += 1; };
  }, [load]);
  const lesson = data?.lesson; const active = data?.active; const cube = active?.cube || FALLBACK_CUBE;
  useEffect(() => {
    setDemoCube(null); setDemoPlaying(false); clearInterval(demoTimer.current);
    return () => clearInterval(demoTimer.current);
  }, [lesson?.id]);
  const request = async (call) => {
    if (pending.current) return;
    pending.current = true;
    const run = generation.current;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const result = await call();
      if (run !== generation.current) return;
      if (Array.isArray(result.data?.errors) && result.data.errors.length) return result.data;
      if (!result.ok || !result.data) {
        const message = result.data?.error?.message ?? result.data?.error;
        setError(typeof message === 'string' ? message : 'That did not save. Try again.');
        return;
      }
      if (result.data.lesson) setData(result.data);
      else {
        const { physical, packet } = result.data;
        setData((current) => ({
          ...current,
          physical: physical ?? current.physical,
          packet: packet ?? current.packet,
        }));
      }
      return result.data;
    } catch {
      if (run === generation.current) setError('That did not save. Try again.');
    } finally {
      if (run === generation.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  };
  const openLesson = (lessonId) => request(() => schoolApi.rubiksCubeOpen({ userId, courseId, grant: cubeGrant, lessonId }));
  const turn = (move) => request(() => schoolApi.rubiksCubeTurn({ userId, courseId, grant: cubeGrant, lessonId: lesson.id, move, expectedRevision: active.revision }));
  const hint = async () => { const next = await request(() => schoolApi.rubiksCubeHint({ userId, courseId, grant: cubeGrant, lessonId: lesson.id })); if (next?.hint) setNotice(`Hint ${next.hint.level} of 3 · ${next.hint.text}`); };
  const answer = async (answers) => { const next = await request(() => schoolApi.rubiksCubeAnswer({ userId, courseId, grant: cubeGrant, lessonId: lesson.id, answers })); if (next?.quiz) setNotice(next.quiz.passed ? `Passed — ${next.quiz.percent}%` : `${next.quiz.percent}% — try again for 80%.`); };
  const completeDemo = () => request(() => schoolApi.rubiksCubeDemo({ userId, courseId, grant: cubeGrant, lessonId: lesson.id }));
  const restart = () => request(() => schoolApi.rubiksCubeRestart({ userId, courseId, grant: cubeGrant, lessonId: lesson.id }));
  const importPhysical = (faces) => request(() => schoolApi.rubiksCubePhysicalImport({ userId, courseId, grant: cubeGrant, faces }));
  const makePacket = () => request(() => schoolApi.rubiksCubePacket({ userId, courseId, grant: cubeGrant, lessonId: lesson.id }));
  const verifyPacket = (faces) => request(() => schoolApi.rubiksCubePacketVerify({ userId, courseId, grant: cubeGrant, packetId: data.packet?.id, faces }));
  const replayDemo = () => {
    if (!lesson?.moves?.length) return;
    clearInterval(demoTimer.current); setDemoPlaying(true); let displayed = FALLBACK_CUBE; let index = 0; setDemoCube(displayed);
    demoTimer.current = setInterval(() => {
      displayed = applyMove(displayed, lesson.moves[index]); setDemoCube(displayed); index += 1;
      if (index >= lesson.moves.length) { clearInterval(demoTimer.current); setDemoPlaying(false); }
    }, 550);
  };
  const demoMoves = useMemo(() => lesson?.moves?.join(' · ') || null, [lesson]);
  const courseTitle = data?.course?.title ?? 'Rubik’s Cube Foundations';
  if (!data || !lesson) return (
    <SchoolActivityFrame title={courseTitle} className="rubiks-cube" onDone={onExit}>
      {error ? <div className="rubiks-cube__card">
        <p role="alert">{error}</p>
        <SchoolButton variant="primary" onClick={load}>Try again</SchoolButton>
      </div> : <p role="status">Loading cube course…</p>}
    </SchoolActivityFrame>
  );
  const displayedCube = lesson.kind === 'demo' && demoCube ? demoCube : cube;
  const units = data.course?.units ?? [];
  const lessons = units.flatMap((unit) => unit.lessons);
  const lessonIndex = lessons.findIndex((item) => item.id === lesson.id);
  const currentLesson = lessons[lessonIndex];
  const nextLesson = lessons[lessonIndex + 1];
  const completed = !active && currentLesson?.completed;
  const interactive = ['lesson', 'solve', 'challenge'].includes(lesson.kind);
  const courseProgress = !preview && `${data.progress?.completed ?? 0} of ${data.progress?.total ?? 0} complete`;
  return (
    <SchoolActivityFrame
      className="rubiks-cube"
      title={courseTitle}
      onDone={onExit}
      progress={<div className="rubiks-cube__toolbar">
        <p>{preview ? 'Preview' : courseProgress}</p>
        {!preview && <>
          {units.length > 0 && <label>
            Lesson
            <SchoolSelect value={lesson.id} disabled={busy} onChange={(event) => openLesson(event.target.value)}>
              {units.map((unit) => <optgroup key={unit.id} label={unit.title}>
                {unit.lessons.map((item) => (
                  <option key={item.id} value={item.id} disabled={!item.unlocked}>
                    {item.title}{item.completed ? ' (complete)' : !item.unlocked ? ' (locked)' : ''}
                  </option>
                ))}
              </optgroup>)}
            </SchoolSelect>
          </label>}
          <SchoolButton variant="secondary" aria-pressed={showPhysical} onClick={() => setShowPhysical((value) => !value)}>
            {showPhysical ? 'Back to lesson' : 'My physical cube'}
          </SchoolButton>
        </>}
      </div>}
    >
      {error && <p className="rubiks-cube__error" role="alert">{error}</p>}
      {!showPhysical && <header className="rubiks-cube__lesson">
        <h2>{lesson.title}</h2>
        {lesson.prompt !== lesson.questions?.[0]?.prompt && <p>{lesson.prompt}</p>}
      </header>}
      {showPhysical ? (
        <PhysicalCubeCoach physical={data.physical} packet={data.packet} busy={busy} lesson={lesson}
          onImport={importPhysical} onPacket={makePacket} onVerify={verifyPacket} />
      ) : completed ? (
        <div className="rubiks-cube__card">
          <h3>Lesson complete</h3>
          {notice && <p role="status">{notice}</p>}
          <div className="rubiks-cube__actions">
            {nextLesson?.unlocked && <SchoolButton variant="primary" disabled={busy} onClick={() => openLesson(nextLesson.id)}>
              Next lesson
            </SchoolButton>}
            <SchoolButton variant="secondary" disabled={busy} onClick={() => openLesson(lesson.id)}>Try lesson again</SchoolButton>
          </div>
        </div>
      ) : (
        <div className="rubiks-cube__activity" data-kind={lesson.kind}>
          {lesson.kind !== 'quiz' && <div className="rubiks-cube__visual">
            {show3d ? <CubePerspective cube={displayedCube} /> : <CubeNet cube={displayedCube} />}
            <SchoolButton variant="plain" className="rubiks-cube__view-toggle" onClick={() => setShow3d((value) => !value)}>
              {show3d ? 'Show flat net' : 'Show 3-D view'}
            </SchoolButton>
          </div>}
          {lesson.kind === 'demo' && <div className="rubiks-cube__card">
            <p>Watch the pattern: <strong>{demoMoves}</strong></p>
            <div className="rubiks-cube__actions">
              <SchoolButton variant={preview ? 'primary' : 'secondary'} disabled={demoPlaying || !demoMoves} onClick={replayDemo}>
                {demoPlaying ? 'Playing…' : 'Replay demonstration'}
              </SchoolButton>
              {!preview && <SchoolButton variant="primary" disabled={busy} onClick={completeDemo}>Finish demonstration</SchoolButton>}
            </div>
            {preview && <p>Open this course from an assignment to save your progress.</p>}
          </div>}
          {lesson.kind === 'quiz' && <Quiz key={lesson.id} lesson={lesson} notice={notice} onAnswer={answer} busy={busy || preview} />}
          {interactive && <div className="rubiks-cube__card">
            <p>Moves: {active?.moves?.length ?? 0}{active?.hints ? ` · Hints used: ${active.hints}` : ''}
              {currentLesson?.bestSeconds != null ? ` · Best: ${currentLesson.bestSeconds}s` : ''}
            </p>
            {notice && <p className="rubiks-cube__notice" role="status">{notice}</p>}
            <TurnControls onMove={turn} disabled={preview || busy || !active} />
            <div className="rubiks-cube__actions">
              <SchoolButton variant="secondary" disabled={busy || preview} onClick={hint}>{active?.hints ? 'Get another hint' : 'Need a hint'}</SchoolButton>
              <SchoolButton variant="plain" disabled={busy || preview} onClick={restart}>Start over</SchoolButton>
            </div>
          </div>}
        </div>
      )}
    </SchoolActivityFrame>
  );
}
