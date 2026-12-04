import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { bindMediaToMaster } from "../../../../../../frontend/src/lib/volume/bindMediaToMaster.js";
import { useLanguageApi } from '../../runtime/useSchoolFeatureApi.js';
import { languageLog } from "./languageLog.js";
import { diffChars } from "./textDiff.js";
import { typeableText } from "../../../portable/contracts/language/typeableText.mjs";
import './ReviewPanel.scss';

/**
 * Study history, newest day first (design §5).
 *
 * This is where the recorded evidence earns its keep: a dictation shows what
 * the learner typed against what was expected, and a recording plays back in
 * their own voice. Neither ever gated anything — the value is seeing it.
 *
 * Days come from the server already folded from the append-only log. Nothing
 * here is a stored rollup.
 */

function DiffLine({ expected, given }) {
  return (
    <span className="lang-diff">
      {/* Against what could be typed, so a skipped ♂/♀ is not shown as missed. */}
      {diffChars(typeableText(expected), given).map((part, i) => (
        <span key={i} className={`lang-diff__${part.type}`}>{part.text}</span>
      ))}
    </span>
  );
}

function RecordingPlayback({ seq, loadRecording }) {
  const [src, setSrc] = useState(null);
  const [status, setStatus] = useState('idle');
  const [attempt, setAttempt] = useState(0);
  const [playHelp, setPlayHelp] = useState(false);
  const audioRef = useRef(null);
  const playButtonRef = useRef(null);
  const transferFocus = useRef(false);
  const open = () => {
    if (status === 'loading') return;
    setSrc(null);
    setPlayHelp(false);
    setStatus('loading');
    setAttempt((count) => count + 1);
  };
  useEffect(() => {
    if (attempt === 0) return undefined;
    let alive = true;
    let objectUrl = null;
    (async () => {
      try {
        const { ok, data } = await loadRecording(seq);
        if (!alive) return;
        if (!ok || !data) { setStatus('error'); return; }
        objectUrl = URL.createObjectURL(data);
        const button = playButtonRef.current;
        transferFocus.current = Boolean(button && button.ownerDocument.activeElement === button);
        setSrc(objectUrl);
        setStatus('ready');
      } catch {
        if (alive) setStatus('error');
      }
    })();
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attempt, seq, loadRecording]);
  useEffect(() => {
    if (!src || status !== 'ready') return undefined;
    const audio = audioRef.current;
    const unbind = bindMediaToMaster(audio);
    let alive = true;
    Promise.resolve().then(() => { if (alive) return audio.play(); })
      .catch(() => { if (alive) setPlayHelp(true); });
    return () => { alive = false; unbind?.(); };
  }, [src, status]);

  useEffect(() => {
    if (!transferFocus.current || (status !== 'ready' && status !== 'error')) return;
    transferFocus.current = false;
    const target = status === 'ready' ? audioRef.current : playButtonRef.current;
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) {
      target.focus();
      const viewport = target.closest('.school-activity__content');
      const heading = viewport?.querySelector('.lang-program__review-heading');
      if (heading) {
        const obscured = heading.getBoundingClientRect().bottom + 8 - target.getBoundingClientRect().top;
        if (obscured > 0) viewport.scrollTop -= obscured;
      }
    }
  }, [status]);

  const handleAudioError = () => {
    const audio = audioRef.current;
    transferFocus.current = Boolean(audio && audio.ownerDocument.activeElement === audio);
    setStatus('error');
  };

  return (
    <div className="lang-review__playback">
      {status === 'ready' ? (
        <>
          <audio ref={audioRef} controls tabIndex={0} preload="metadata" src={src} aria-label="Saved recording"
            onPlay={() => setPlayHelp(false)} onError={handleAudioError} />
          {playHelp && <p role="status">Press play to listen to this recording.</p>}
        </>
      ) : (
        <>
          <SchoolButton ref={playButtonRef} variant="secondary" density="compact"
            aria-disabled={status === 'loading' || undefined} onClick={open}>
            {status === 'loading' ? 'Loading recording…' : status === 'error' ? 'Retry playback' : 'Play recording'}
          </SchoolButton>
          {status === 'error' && <p className="lang-review__missing" role="status">Could not load this recording.</p>}
        </>
      )}
    </div>
  );
}

function Item({ item, languages, loadRecording, showAnswerComparison }) {
  /**
   * THE HEADLINE IS THE PROMPT, and which language that is depends on the rung.
   *
   * Dictation hears Korean and writes Korean, so its prompt has no text at all
   * — the English line is the only thing on the row saying what the sentence
   * meant, and the diff beneath it compares Korean to Korean.
   *
   * Interpretation READS Korean and writes English, so the English line is the
   * answer. Printing it as the headline put the answer above a diff of the
   * answer against the answer — the same sentence three times in two languages'
   * worth of space, with the Korean the child was actually looking at nowhere
   * on the row. Worse, the revealed row beside it shows the Korean, so two
   * interpretation rows on one shelf did not read as the same exercise.
   */
  const promptText = item.rung === 'interpretation'
    ? item.text?.[languages?.target]
    : item.text?.[languages?.source];

  if (item.rung === 'recording') {
    return (
      <li className="lang-review__item">
        <span className="lang-review__rung">Recording</span>
        <span className="lang-review__sentence">{item.text?.[languages?.target]}</span>
        {item.hasAudio
          ? <RecordingPlayback seq={item.seq} loadRecording={loadRecording} />
          : <span className="lang-review__missing">No recording saved.</span>}
      </li>
    );
  }

  /**
   * A REVEAL, said as a reveal. It has to be tested BEFORE the `given` branch
   * and before the fallthrough: a revealed row carries no written answer, so
   * the last branch — which assumes "no answer" means "repetition" — would
   * file every sentence a child gave up on as a repetition they completed.
   * The one surface where a learner reads their own record back is the last
   * place a reveal is allowed to turn into something else.
   */
  if (item.revealed) {
    return (
      <li className="lang-review__item">
        <span className="lang-review__rung">
          {item.rung === 'dictation' ? 'Dictation' : 'Interpretation'}
        </span>
        <span className="lang-review__sentence">{item.text?.[languages?.target]}</span>
        {/* No diff and no score, because there was nothing to compare: what is
            worth keeping on the shelf is the answer itself, which is the one
            thing this sentence can still teach. */}
        <span className="lang-review__shown">Answer shown: {item.expected}</span>
      </li>
    );
  }

  if (item.given != null) {
    return (
      <li className="lang-review__item">
        <span className="lang-review__rung">
          {item.rung === 'dictation' ? 'Dictation' : 'Interpretation'}
        </span>
        <span className="lang-review__sentence">{promptText}</span>
        <dl className={showAnswerComparison ? 'lang-review__comparison' : 'lang-review__answers'}>
          <div><dt>{showAnswerComparison ? 'Learner response' : 'You answered'}</dt><dd>{item.given || 'No text entered'}</dd></div>
          {(showAnswerComparison || (item.expected && item.given !== item.expected)) && (
            <div><dt>{showAnswerComparison ? 'Expected' : 'Expected answer'}</dt><dd>{item.expected}</dd></div>
          )}
          {showAnswerComparison && <div><dt>Differences</dt><dd><DiffLine expected={item.expected} given={item.given} /></dd></div>}
        </dl>
        {typeof item.accuracy === 'number' && (
          <span className="lang-review__score"><span>{Math.round(item.accuracy * 100)}%</span> accuracy</span>
        )}
      </li>
    );
  }

  return (
    <li className="lang-review__item">
      <span className="lang-review__rung">Repetition</span>
      <span className="lang-review__sentence">{item.text?.[languages?.target]}</span>
    </li>
  );
}

/**
 * Where the history and the recordings come from. The child's Review tab
 * reads through their launch grant; the teacher console passes its own
 * `source` (the same history behind the teacher gate), so both read one
 * rendering of the record rather than two that can disagree.
 */
function learnerSource(languageApi, userId, corpusId, studyGrant) {
  return {
    history: () => languageApi.history(userId, corpusId, studyGrant),
    recording: (seq) => languageApi.recordingBlob(userId, corpusId, seq, studyGrant),
  };
}

/** When a ladder day was worked, from its items' own stamps — the calendar
 *  date a grown-up reads by, beside the ladder's own day number. */
function workedOn(items) {
  const stamps = items.map((item) => Date.parse(item?.at)).filter(Number.isFinite);
  if (!stamps.length) return null;
  return new Date(Math.min(...stamps)).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export default function ReviewPanel({ userId, corpusId, studyGrant, source = null, showDates = false, showAnswerComparison = false, currentDay = null }) {
  const languageApi = useLanguageApi();
  const dayId = useId();
  const [selectedDay, setSelectedDay] = useState(undefined);
  const [history, setHistory] = useState(null);
  const [status, setStatus] = useState('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const retryFocus = useRef(false);
  const resultRef = useRef(null);
  const read = useMemo(() => source ?? learnerSource(languageApi, userId, corpusId, studyGrant), [source, languageApi, userId, corpusId, studyGrant]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setStatus(previous => previous === 'retrying' ? previous : 'loading');
      setSelectedDay(undefined);
      const { ok, data } = await Promise.resolve().then(() => read.history()).catch(() => ({ ok: false }));
      if (!alive) return;
      if (!ok || !Array.isArray(data?.days)) {
        languageLog.programError('history-failed', { corpus: corpusId });
        setStatus('error');
        return;
      }
      setHistory(data);
      setStatus(data.days.length ? 'ready' : 'empty');
    })();
    return () => { alive = false; };
  }, [read, corpusId, reloadKey]);

  useEffect(() => {
    if (!retryFocus.current || (status !== 'ready' && status !== 'empty')) return;
    retryFocus.current = false;
    const target = resultRef.current;
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) target.focus();
  }, [status]);

  if (status === 'loading') return <div className="lang-review__status" role="status"><h3>Loading study history…</h3></div>;
  if (status === 'error' || status === 'retrying') {
    const retrying = status === 'retrying';
    return (
      <div className="lang-review__status">
        <h3 role={retrying ? 'status' : 'alert'}>{retrying ? 'Checking study history…' : 'Could not load history.'}</h3>
        <SchoolButton variant="secondary" density="compact" aria-disabled={retrying || undefined} onClick={() => {
          if (retrying) return;
          retryFocus.current = true;
          setStatus('retrying');
          setReloadKey((key) => key + 1);
        }}>
          {retrying ? 'Checking…' : 'Try again'}
        </SchoolButton>
      </div>
    );
  }
  if (status === 'empty') return <div className="lang-review__status"><h3 ref={resultRef} tabIndex={-1}>Nothing studied yet.</h3><p>Saved sentences will appear here after you study.</p></div>;

  const languages = history.corpus?.languages;
  const defaultDay = history.days.find(({ day }) => day === currentDay)?.day ?? history.days[0]?.day;
  const openDay = selectedDay === undefined ? defaultDay : selectedDay;
  return (
    <div className="lang-review">
      {history.days.map(({ day, items }) => {
        const expanded = day === openDay;
        const panelId = `${dayId}-${day}`;
        const date = showDates ? workedOn(items) : null;
        return (
          <section key={day} className="lang-review__day">
            <h3 className="lang-review__day-title">
              <SchoolButton ref={day === defaultDay ? resultRef : undefined} variant="secondary" density="compact"
                className="lang-review__day-toggle"
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={() => setSelectedDay(expanded ? null : day)}
              >
                <span>Day {day}{date ? ` · ${date}` : ''}{!date && day === currentDay ? ' · Current day' : ''}</span>
                <span className="lang-review__count">{items.length} {items.length === 1 ? 'entry' : 'entries'}</span>
              </SchoolButton>
            </h3>
            <div id={panelId} hidden={!expanded}>
              {expanded && (
                <ul className="lang-review__list">
                  {items.map((item, i) => (
                    <Item
                      key={`${item.seq}-${item.rung}-${i}`}
                      item={item}
                      languages={languages}
                      loadRecording={read.recording}
                      showAnswerComparison={showAnswerComparison}
                    />
                  ))}
                </ul>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
