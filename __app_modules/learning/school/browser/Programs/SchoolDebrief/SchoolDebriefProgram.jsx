import { SchoolActivityFrame } from '../../portal/SchoolActivityFrame.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSchoolDebriefApi } from "./schoolDebriefApi.js";
import { schoolDebriefLog } from "./schoolDebriefLog.js";
import { useInputStall } from "../shared/useInputStall.js";
import SchoolDebriefStartCard from "./SchoolDebriefStartCard.jsx";
import SchoolDebriefRail, { debriefSteps } from "./SchoolDebriefRail.jsx";
import Icon from "../../home/icons/Icon.jsx";
import TypedText from "../shared/TypedText.jsx";
import PromptItem from "./items/PromptItem.jsx";
import ChipsItem from "./items/ChipsItem.jsx";
import ChoiceItem from "./items/ChoiceItem.jsx";
import ShortAnswerItem from "./items/ShortAnswerItem.jsx";
import RetryButton from "./RetryButton.jsx";
import SummaryItem from "./items/SummaryItem.jsx";
import TalkToGrownUpItem from "./items/TalkToGrownUpItem.jsx";
import { useSchoolApi, useScopedSchoolClient } from "../../runtime/useSchoolApi.js";
import "./SchoolDebrief.scss";

// "Still there?" at the first stall (45 s, spec §6); close to the keypad 5 minutes after the last input.
const NUDGE_AT_MS = 45_000;
const EXIT_AFTER_MS = 5 * 60 * 1000;
const FINISHED = ['completed', 'excused', 'rejected'];
const LOAD_FAILED = 'The debrief could not load. Try again.';
const firstMissing = (prompts, entries, from = 0) => prompts.findIndex((p, i) => i >= from && !(p.id in (entries ?? {})));
const QUOTE_LIMIT_MS = 2000;
const withLimit = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), QUOTE_LIMIT_MS))]);

export default function SchoolDebriefProgram({ learnerId, learnerName = null, debriefGrant, lateDay = null, today: todayProp = null, onExit }) {
  const api = useScopedSchoolClient(createSchoolDebriefApi, null, { learnerId, grant: debriefGrant });
  const schoolApi = useSchoolApi();
  const [todayView, setTodayView] = useState(null);
  const [day, setDay] = useState(null);       // the study day being worked on (null = start card)
  const [view, setView] = useState(null);
  const [promptIdx, setPromptIdx] = useState(0);
  const [result, setResult] = useState(null);  // the current question's grade, shown before Next
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [nudge, setNudge] = useState(false);
  const [earned, setEarned] = useState(null);
  const [retry, setRetry] = useState(0);
  const [failedStart, setFailedStart] = useState(null);
  const prompts = view?.prompts ?? todayView?.prompts ?? null; // the server owns the list; never a local fallback
  const [probeN, setProbeN] = useState(0); // each probe is its own PromptItem: a reply must never carry into the next probe
  const [currentQid, setCurrentQid] = useState(null); // the question on screen; the server's `next` moves on once it is answered

  useEffect(() => { schoolDebriefLog.mounted({ learnerId, lateDay }); return () => schoolDebriefLog.unmounted({ learnerId }); }, [learnerId, lateDay]);
  useEffect(() => {
    if (!debriefGrant || !todayProp) return;
    (async () => {
      const r = await api.day(todayProp);
      if (r.ok) { setTodayView(r.data); setError(null); } else setError('The debrief could not load. Try again.');
    })();
  }, [api, debriefGrant, todayProp, retry]);
  useInputStall(day ? `${day}:${view?.next?.kind}:${view?.next?.id}:${promptIdx}` : 'start', (ms) => {
    schoolDebriefLog.stall({ ms, day });
    if (ms >= NUDGE_AT_MS) setNudge(true);
  }, { enabled: Boolean(debriefGrant) }); // every screen the program is mounted on with a grant: start card, notice and error too
  // Any input clears the nudge (below), which cancels this timer.
  useEffect(() => { if (!nudge) return undefined; const t = setTimeout(() => onExit?.(), EXIT_AFTER_MS - NUDGE_AT_MS); return () => clearTimeout(t); }, [nudge, onExit]);
  useEffect(() => {
    const clear = () => setNudge(false);
    window.addEventListener('keydown', clear);
    window.addEventListener('click', clear);
    return () => {
      window.removeEventListener('keydown', clear);
      window.removeEventListener('click', clear);
    };
  }, []);

  const apply = (r) => { if (r.ok) { setView(r.data); setError(null); } else setError(r.data?.error ?? 'Something went wrong. Try again.'); return r.ok; };
  // Coins are shown only when the bank is live (house rule: no silver figure
  // before then). Every read is bounded and a failure reads as "no data".
  const [coinsLive, setCoinsLive] = useState(null); // null = not read yet: show neither silver nor "Coins start soon"
  const weekSilver = async () => {
    const bank = await withLimit(Promise.resolve().then(() => schoolApi.economyBank(learnerId)).catch(() => null));
    const live = Boolean(bank?.ok && bank.data?.mode === 'live');
    setCoinsLive(live);
    if (!live) return null;
    const r = await withLimit(Promise.resolve().then(() => schoolApi.earningsPreview(learnerId)).catch(() => null));
    return r?.ok ? { total: r.data?.totals?.silver ?? 0, lines: r.data?.lines ?? [] } : null;
  };

  const start = useCallback(async (d) => {
    setBusy(true);
    const r = await api.open(d);
    setBusy(false);
    if (!apply(r)) { setFailedStart(d); return; }
    setFailedStart(null);
    setDay(d);
    const list = r.data.prompts ?? prompts;
    const missing = list ? firstMissing(list, r.data.entries) : -1;
    setPromptIdx(!list || missing < 0 ? (list?.length ?? 0) : missing);
    schoolDebriefLog.resume({ day: d, phase: r.data.phase });
    await weekSilver();
  }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  const takeFor = useCallback(async (blob) => { const r = await api.take(day, blob); return r.ok ? r.data : null; }, [api, day]);

  const submitPrompt = async (promptId, body) => {
    setBusy(true);
    const r = await api.entry(day, { promptId, ...body });
    if (apply(r)) {
      const list = r.data.prompts ?? prompts ?? [];
      const next = firstMissing(list, r.data.entries, promptIdx + 1);
      if (next >= 0) setPromptIdx(next);
      else setPromptIdx(list.length); // the submit effect below takes it from here
    }
    setBusy(false);
  };
  // A probe reply moves to a fresh field only once the server has it. A failed
  // send re-reads the day: if the server got the reply anyway (the response was
  // lost) the view moves on; otherwise the words stay and Next sends them again.
  const sendProbe = async (b) => {
    setBusy(true);
    const asked = view?.clarify?.prompt ?? null;
    let r;
    try { r = await api.clarify(day, b); } catch { r = { ok: false, data: null }; }
    if (apply(r)) setProbeN((n) => n + 1);
    else {
      let now;
      try { now = await api.day(day); } catch { now = null; }
      const moved = now?.ok && (now.data?.phase !== 'clarify' || (now.data?.clarify?.prompt ?? null) !== asked);
      if (moved) {
        schoolDebriefLog.probeRecovered({ day, phase: now.data.phase });
        setView(now.data); setError(null);
        if (now.data.phase === 'clarify') setProbeN((n) => n + 1);
      }
    }
    setBusy(false);
  };
  const answering = useRef(false);
  const answer = async (question, response) => {
    if (answering.current) return;
    answering.current = true;
    setBusy(true);
    setCurrentQid(question.id);
    let r;
    try { r = await api.answer(day, { questionId: question.id, response }); }
    catch (e) { r = { ok: false, data: { error: 'Try again.' } }; }
    finally { answering.current = false; }
    setBusy(false);
    if (r.ok) setResult(r.data); else setError(r.data?.error ?? 'Try again.');
  };
  // Fetch first, then swap view and clear the grade together: the answered
  // question must never re-render as answerable during the round trip.
  const advance = async () => {
    if (busy) return;
    setBusy(true);
    const r = await api.day(day);
    if (r.ok) { setView(r.data); setResult(null); setError(null); } else setError(r.data?.error ?? 'Something went wrong. Try again.');
    setBusy(false);
  };
  // After the last prompt the server wants a submit. Re-entry with all three
  // entries saved lands here too. Ref-guarded like complete.
  const submitting = useRef(false);
  const readyToSubmit = Boolean(day) && Boolean(view) && Boolean(prompts) && promptIdx >= prompts.length && !view.questions
    && !['clarify', ...FINISHED].includes(view.phase) && !busy && !error;
  useEffect(() => {
    if (!readyToSubmit || submitting.current) return;
    submitting.current = true;
    (async () => {
      setBusy(true);
      apply(await api.submit(day));
      setBusy(false);
      submitting.current = false;
    })();
  }, [readyToSubmit, retry]); // eslint-disable-line react-hooks/exhaustive-deps
  // Completing is an effect of the server saying "complete is next", never a
  // side effect of rendering. The ref keeps a re-render from completing twice.
  const completing = useRef(false);
  const readyToComplete = Boolean(day) && view?.next?.kind === 'complete' && !result && !FINISHED.includes(view?.phase);
  useEffect(() => {
    if (!readyToComplete || completing.current) return;
    completing.current = true;
    (async () => {
      setBusy(true);
      const done = await api.complete(day);
      setBusy(false);
      if (apply(done)) {
        const after = await weekSilver();
        if (after) setEarned({ weekSilver: after.total });
      }
      completing.current = false;
    })();
  }, [readyToComplete, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  // Today already done when the program opens: the summary still obeys the bank gate (R1).
  const doneOnOpen = !day && !lateDay && ['completed', 'excused'].includes(todayView?.phase);
  useEffect(() => { if (doneOnOpen) weekSilver(); }, [doneOnOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const tryAgain = () => { setError(null); if (!day && failedStart) start(failedStart); else setRetry((n) => n + 1); };
  const waiting = (text) => (
    <section className="sd-item sd-waiting">
      <p className="sd-thinking" role="status"><TypedText text={text} hold /></p>
      {error && <div className="sd-controls"><RetryButton onRetry={tryAgain} /></div>}
    </section>
  );
  const notice = (text, withRetry = false) => (
    <section className="sd-item sd-waiting">
      <p className="sd-notice">{text}</p>
      {withRetry && <div className="sd-controls"><RetryButton onRetry={tryAgain} /></div>}
    </section>
  );

  let body;
  if (!debriefGrant) body = notice('Open your debrief with the code on your agenda.');
  else if (error && !view && !todayView) body = notice(error, true);
  else if (doneOnOpen) body = <SummaryItem view={todayView} earned={null} coinsLive={coinsLive} onFinish={onExit} />;
  else if (!day && todayView?.phase === 'rejected' && !lateDay) body = <TalkToGrownUpItem onFinish={onExit} />;
  else if (!day && error && failedStart) body = notice(error, true);
  else if (!day) body = todayView ? <SchoolDebriefStartCard today={todayView} lateDay={lateDay} onStart={start} /> : waiting('Loading…');
  else if (!view) body = waiting('Loading…');
  else if (!['completed', 'excused', 'rejected'].includes(view.phase) && !prompts) body = notice(LOAD_FAILED, true);
  else if (['completed', 'excused'].includes(view.phase)) body = <SummaryItem view={view} earned={earned} coinsLive={coinsLive} onFinish={onExit} />;
  else if (view.phase === 'rejected') body = <TalkToGrownUpItem onFinish={onExit} />;
  else if (promptIdx < prompts.length && !view.questions && view.phase !== 'clarify') {
    const p = prompts[promptIdx];
    const back = promptIdx > 0 ? () => setPromptIdx(promptIdx - 1) : null;
    body = p.kind === 'chips'
      ? <ChipsItem prompt={p} options={view.classOptions ?? todayView?.classOptions ?? []} initial={view.entries?.[p.id]?.text ?? ''} busy={busy} onBack={back} onSubmit={(b) => submitPrompt(p.id, b)} />
      : <PromptItem prompt={p} initial={view.entries?.[p.id]?.text ?? ''} busy={busy} onTake={takeFor} onBack={back} onSubmit={(b) => submitPrompt(p.id, b)} />;
  } else if (view.phase === 'clarify') {
    body = <PromptItem key={`clarify-${probeN}-${view.clarify.prompt}`} prompt={{ id: 'clarify', text: view.clarify.prompt, required: true }} initial="" busy={busy} onTake={takeFor} onSubmit={sendProbe} />;
  } else if (!view.questions) body = waiting('Reading your answer…');
  else if (view.next?.kind === 'question' || result) {
    const q = view.questions.find((x) => x.id === (result ? currentQid : view.next.id));
    body = q.kind === 'choice'
      ? <ChoiceItem question={q} result={result} busy={busy} onAnswer={(o) => answer(q, o)} onContinue={advance} />
      : <ShortAnswerItem question={q} result={result} onTake={takeFor} busy={busy} onAnswer={(t) => answer(q, t)} onContinue={advance} />;
  } else if (view.next?.kind === 'complete') body = waiting('Saving…');
  else body = waiting('Reading your answer…');

  // Finished screens carry their own Done; every other screen keeps the
  // rail's way out, so the shell's corner Done is not drawn over this program.
  const finished = ['completed', 'excused', 'rejected'].includes(view?.phase) || doneOnOpen || (!day && todayView?.phase === 'rejected' && !lateDay);
  const qs = view?.questions ?? null;
  const answered = qs ? Object.keys(view.answers ?? {}).length : 0;
  const stepLabel = !view || finished || !day ? null
    : qs ? `Question ${Math.min(answered + 1, qs.length)} of ${qs.length}`
      : view.phase === 'clarify' ? 'One more thing'
        : prompts?.length && promptIdx < prompts.length ? `Part ${promptIdx + 1} of ${prompts.length}` : null;
  const steps = debriefSteps({ prompts, view: day ? view : (doneOnOpen ? todayView : null), day: day ?? (doneOnOpen ? todayView?.studyDay : null), promptIdx });
  const stop = onExit && !finished ? () => { schoolDebriefLog.stop({ day, phase: view?.phase ?? null, promptIdx }); onExit(); } : null;

  return (
    <SchoolActivityFrame className="sd-program" layout="split" navigation={
      <SchoolDebriefRail learnerId={learnerId} learnerName={learnerName} late={Boolean(view?.late ?? (day && day === lateDay))} steps={steps} onStop={stop} />
    }>
      <div className="sd-main">
        {nudge && !finished && <p className="sd-nudge" role="status">Still there? Tap the screen or press any key to keep going.</p>}
        {error && view && <p className="sd-alert" role="alert">{error}</p>}
        <div className="sd-panel">
          {stepLabel && <p className="sd-panel__step">{stepLabel}</p>}
          {body}
        </div>
      </div>
    </SchoolActivityFrame>
  );
}
