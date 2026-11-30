/**
 * The grown-up panel (spec §12 parent view), opened from the Door.
 *
 * Proof of a grown-up is two touches: the first finger names who is there
 * (host identify lock), the second confirms an `identify` intent for that
 * person on the server. That done intent's id is the `parentIntentId` every
 * parent call carries; the server refuses with NOT_PARENT when the person is
 * not a parent. Closes after 60 s without a touch, or on Done. An unpaid
 * certificate is marked paid with `parent.redeem('dsx:certificate:<id>')` after
 * the grown-up hands over the cash.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import getLogger from '@/lib/logging/Logger.js';
import { marketApi, waitForIntent } from '../../market/marketApi.js';
import { useMarketIntent } from '../../market/useMarketIntent.js';
import { useBankIdentity } from '../identityContext.js';
import { useIdentifyHold } from '../useIdentifyHold.js';
import { useIdle } from '../useBank.js';
import { Choices, Empty, Face, Stepper } from '../components.jsx';
import { dayText, usdText, wholeCoins } from '../bankFormat.js';

export const PARENT_IDLE_MS = 60000;
export const FREE_TIME_REASONS = ['Helped out', 'Chores done', 'Special day', 'Made up for a glitch'];

function approvalText(a, nameOf) {
  if (a.kind === 'cash-out') return `${nameOf(a.person || a.from)} wants to cash out ${wholeCoins(a.amount)} ${a.currency || 'coins'} (${usdText(a.usd)})`;
  if (a.kind === 'transfer') return `${nameOf(a.from)} wants to give ${nameOf(a.to)} ${wholeCoins(a.amount)} ${a.currency || 'coins'}`;
  return `${nameOf(a.person || a.from)}: ${a.kind}`;
}

/** Proving a grown-up is there: who → touch again → overview. */
function useParentProof(logger) {
  const identity = useBankIdentity();
  const { start, phase, intent, error } = useMarketIntent();
  const [who, setWho] = useState(null);
  const [overview, setOverview] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [parentIntentId, setParentIntentId] = useState(null);

  // Step 1: who is at the reader.
  useEffect(() => {
    if (who || !identity?.registerIdentify) return undefined;
    let live = true;
    const arm = () => Promise.resolve(identity.registerIdentify('bank-parent')).then((v) => {
      if (!live) return;
      if (v?.matched && v.userId) { logger.info('bank.parent.finger', { person: v.userId }); setWho(v.userId); }
      else if (v?.reason !== 'cancelled') arm();
    }).catch(() => {});
    arm();
    return () => { live = false; identity.clearUnlock?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who]);

  // Step 2: an identify intent for that person, confirmed by a second touch.
  useEffect(() => {
    if (!who) return;
    start({ owner: who, action: 'identify' }).then((r) => {
      if (r?.state === 'done' && r.intent?.id) setParentIntentId(r.intent.id);
    });
  }, [who, start]);
  useIdentifyHold(phase === 'waiting', 'bank-parent-confirm');

  const load = useCallback(async (id = parentIntentId) => {
    if (!id) return;
    const r = await marketApi.parent.overview(id);
    if (r.ok) { setOverview(r.value); setRefusal(null); logger.info('bank.parent.opened', { person: who }); }
    else {
      setRefusal(r.code === 'NOT_PARENT' || r.status === 403 ? 'Only a grown-up can open this.' : r.message);
      logger.warn('bank.parent.refused', { person: who, code: r.code });
    }
  }, [parentIntentId, who, logger]);
  useEffect(() => { if (parentIntentId) load(parentIntentId); }, [parentIntentId, load]);

  const failed = ['failed', 'refused', 'expired'].includes(phase)
    ? (phase === 'expired' ? 'Time ran out. Try again.' : (error?.message || 'That did not work.'))
    : null;
  return { who, phase, intent, overview, refusal: refusal || failed, parentIntentId, reload: load };
}

function CashIn({ kids, nameOf, parentIntentId, onChanged, logger }) {
  const [person, setPerson] = useState(kids[0] || null);
  const [usd, setUsd] = useState(5);
  const [state, setState] = useState({ phase: 'idle' });
  const abort = useRef(null);
  useEffect(() => () => abort.current?.abort(), []);
  useIdentifyHold(state.phase === 'waiting', 'bank-cash-in');

  const go = async () => {
    setState({ phase: 'opening' });
    const r = await marketApi.parent.cashIn(person, usd, parentIntentId);
    if (!r.ok) { setState({ phase: 'failed', message: r.message }); logger.warn('bank.parent.cash-in.refused', { person, code: r.code }); return; }
    setState({ phase: 'waiting' });
    const ctl = new AbortController(); abort.current = ctl;
    const w = await waitForIntent(r.value.id, { signal: ctl.signal });
    if (w.state === 'cancelled') return;
    logger.info('bank.parent.cash-in', { person, usd, state: w.state });
    if (w.state === 'done') { setState({ phase: 'done' }); onChanged(); }
    else setState({ phase: 'failed', message: w.state === 'expired' ? 'Time ran out. Nothing changed.' : (w.intent?.error?.message || 'That did not work.') });
  };

  if (!kids.length) return <Empty>No kids to record cash for.</Empty>;
  return (
    <div className="bank-parent__form">
      <Choices label="Cash for" value={person} onChange={setPerson}
        options={kids.map((k) => ({ value: k, aria: nameOf(k), label: <><Face id={k} name={nameOf(k)} size="sm" /> {nameOf(k)}</> }))} />
      <Stepper label="Dollars" value={usd} min={1} max={100} onChange={setUsd} unit="dollars" />
      {state.phase === 'waiting' && <p className="bank-sheet__big" data-testid="cash-in-waiting">{nameOf(person)}, touch the reader to take your coins</p>}
      {state.phase === 'done' && <p className="bank-preview" role="status">{nameOf(person)} got the coins for {usdText(usd)}.</p>}
      {state.phase === 'failed' && <p className="bank-preview is-refused" role="status">{state.message}</p>}
      <Button variant="primary" busy={state.phase === 'opening' || state.phase === 'waiting'} onClick={go}>Record {usdText(usd)} cash</Button>
    </div>
  );
}

function FamilyTime({ screens, parentIntentId, logger }) {
  const [device, setDevice] = useState(screens[0]?.id || null);
  const [msg, setMsg] = useState(null);
  const label = (id) => screens.find((s) => s.id === id)?.label || id;
  if (!screens.length) return <Empty>No screens are set up for games.</Empty>;
  const go = async () => {
    const r = await marketApi.parent.familyTime({ parentIntentId, product: 'game-time', device, consumer: 'arcade' });
    logger.info('bank.parent.family-time', { device, ok: r.ok, code: r.ok ? null : r.code });
    setMsg(r.ok ? { ok: true, text: `Family time is open on ${label(device)}.` } : { ok: false, text: r.message });
  };
  return (
    <div className="bank-parent__form">
      <Choices label="Family time screen" value={device} onChange={setDevice} options={screens.map((s) => ({ value: s.id, label: s.label }))} />
      {msg && <p className={`bank-preview${msg.ok ? '' : ' is-refused'}`} role="status">{msg.text}</p>}
      <Button variant="primary" onClick={go}>Start family time</Button>
    </div>
  );
}

function FreeTime({ kids, nameOf, parentIntentId, onChanged, logger }) {
  const [person, setPerson] = useState(kids[0] || null);
  const [minutes, setMinutes] = useState(15);
  const [note, setNote] = useState(FREE_TIME_REASONS[0]);
  const [msg, setMsg] = useState(null);
  if (!kids.length) return <Empty>No kids to give time to.</Empty>;
  const go = async () => {
    const r = await marketApi.parent.freeGrant({ parentIntentId, person, product: 'game-time', units: minutes, note });
    logger.info('bank.parent.free-time', { person, minutes, ok: r.ok, code: r.ok ? null : r.code });
    setMsg(r.ok ? { ok: true, text: `${nameOf(person)} got ${minutes} free minutes.` } : { ok: false, text: r.message });
    if (r.ok) onChanged();
  };
  return (
    <div className="bank-parent__form">
      <Choices label="Free time for" value={person} onChange={setPerson}
        options={kids.map((k) => ({ value: k, aria: nameOf(k), label: <><Face id={k} name={nameOf(k)} size="sm" /> {nameOf(k)}</> }))} />
      <Stepper label="Free minutes" value={minutes} min={5} max={120} step={5} bigStep={30} onChange={setMinutes} unit="min" />
      <Choices label="Reason" value={note} onChange={setNote} options={FREE_TIME_REASONS.map((r) => ({ value: r, label: r }))} />
      {msg && <p className={`bank-preview${msg.ok ? '' : ' is-refused'}`} role="status">{msg.text}</p>}
      <Button variant="primary" onClick={go}>Give {minutes} minutes</Button>
    </div>
  );
}

/** One unpaid certificate: hand over the cash, then mark it paid (redeem by its token). */
function CertificateRow({ cert, nameOf, parentIntentId, onChanged, logger }) {
  const [step, setStep] = useState('idle'); // idle | confirm | sending
  const [msg, setMsg] = useState(null);
  const name = nameOf(cert.owner);
  const usd = usdText(cert.amount?.usd);
  const pay = async () => {
    setStep('sending');
    const r = await marketApi.parent.redeem(`dsx:certificate:${cert.id}`, parentIntentId);
    logger.info('bank.parent.redeem', { id: cert.id, ok: r.ok, code: r.ok ? null : r.code });
    setStep('idle');
    if (r.ok) { setMsg(null); onChanged(); } else setMsg(r.message);
  };
  return (
    <li data-testid={`certificate-${cert.id}`}>
      <span>{name}: {usd}{cert.expiresAt ? ` · use by ${dayText(cert.expiresAt)}` : ''}</span>
      {step === 'idle' && <Button variant="secondary" onClick={() => { setMsg(null); setStep('confirm'); }}>Paid out</Button>}
      {step !== 'idle' && (
        <span className="bank-parent__confirm" role="group" aria-label={`Pay ${name}`}>
          <span>Hand {name} {usd}, then press Paid out</span>
          <span className="bank-row">
            <Button variant="secondary" disabled={step === 'sending'} onClick={() => setStep('idle')}>Cancel</Button>
            <Button variant="primary" busy={step === 'sending'} onClick={pay}>Paid out</Button>
          </span>
        </span>
      )}
      {msg && <span className="bank-preview is-refused" role="status">{msg}</span>}
    </li>
  );
}

export default function ParentPanel({ people = [], screens = [], nameOf: baseName, onClose, idleMs = PARENT_IDLE_MS }) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-parent' }), []);
  const proof = useParentProof(logger);
  const { overview, parentIntentId, reload } = proof;
  const [busyId, setBusyId] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);

  const close = useCallback((reason) => { logger.info('bank.parent.closed', { reason }); onClose(); }, [logger, onClose]);
  const { bump } = useIdle({ armed: true, ms: idleMs, onIdle: () => close('idle') });

  const names = useMemo(() => new Map((overview?.kids || []).map((k) => [k.person, k.name])), [overview]);
  const nameOf = useCallback((id) => names.get(id) || baseName(id), [names, baseName]);
  const kids = useMemo(() => [...new Set([...(overview?.kids || []).map((k) => k.person), ...people])], [overview, people]);

  const decide = async (a, approve) => {
    setBusyId(a.id);
    const r = await marketApi.parent.decide(a.id, approve, parentIntentId);
    setBusyId(null);
    logger.info('bank.parent.decided', { id: a.id, kind: a.kind, approve, ok: r.ok, code: r.ok ? null : r.code });
    setActionMsg(r.ok ? null : r.message);
    if (r.ok) reload();
  };
  const togglePause = async () => {
    const paused = !overview?.switches?.spending_paused;
    const r = await marketApi.parent.switches({ parentIntentId, spending_paused: paused });
    logger.info('bank.parent.switch', { spending_paused: paused, ok: r.ok });
    setActionMsg(r.ok ? null : r.message);
    if (r.ok) reload();
  };

  let body;
  if (proof.refusal) {
    body = <p className="bank-sheet__big" role="status" data-testid="parent-refused">{proof.refusal}</p>;
  } else if (!proof.who) {
    body = <p className="bank-sheet__big">Grown-up, put your finger on the scanner</p>;
  } else if (!overview) {
    body = (
      <div className="bank-sheet__finger" data-testid="parent-confirm">
        <Face id={proof.who} name={nameOf(proof.who)} size="lg" />
        <p className="bank-sheet__big">{proof.phase === 'waiting' ? "Touch again to confirm you're a grown-up" : 'Checking…'}</p>
      </div>
    );
  } else {
    const o = overview;
    const paused = !!o.switches?.spending_paused;
    body = (
      <div className="bank-parent" data-testid="parent-panel">
        {actionMsg && <p className="bank-preview is-refused" role="status">{actionMsg}</p>}
        <section className="bank-card">
          <h3 className="bank-card__title">Bank</h3>
          <p className="bank-card__label">Mode: {o.mode} · Config {o.valid ? 'OK' : 'has errors'} · {(o.defaultsUsed || []).length} settings on defaults</p>
          {(o.errors || []).length > 0 && <ul className="bank-list">{o.errors.map((e, i) => <li key={i}>{typeof e === 'string' ? e : e.message || JSON.stringify(e)}</li>)}</ul>}
          <p className="bank-card__label">Cash in the reserve: {o.reserveUsd == null ? 'not tracked' : usdText(o.reserveUsd)}</p>
          <Button variant={paused ? 'primary' : 'secondary'} role="switch" aria-checked={paused} onClick={togglePause}>
            {paused ? 'Spending is paused. Tap to allow.' : 'Spending is on. Tap to pause.'}
          </Button>
        </section>

        <section className="bank-card">
          <h3 className="bank-card__title">Waiting for you</h3>
          {(o.approvals || []).length === 0 ? <Empty>Nothing to approve.</Empty> : (
            <ul className="bank-list bank-parent__approvals">
              {o.approvals.map((a) => (
                <li key={a.id} data-testid={`approval-${a.id}`}>
                  <span>{approvalText(a, nameOf)}{a.note ? ` · “${a.note}”` : ''}</span>
                  <span className="bank-row">
                    <Button variant="secondary" disabled={busyId === a.id} onClick={() => decide(a, false)}>Decline</Button>
                    <Button variant="primary" disabled={busyId === a.id} onClick={() => decide(a, true)}>Approve</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bank-card">
          <h3 className="bank-card__title">Record cash</h3>
          <CashIn kids={kids} nameOf={nameOf} parentIntentId={parentIntentId} onChanged={reload} logger={logger} />
        </section>

        <section className="bank-card">
          <h3 className="bank-card__title">Free game time</h3>
          <FreeTime kids={kids} nameOf={nameOf} parentIntentId={parentIntentId} onChanged={reload} logger={logger} />
        </section>

        <section className="bank-card">
          <h3 className="bank-card__title">Family time</h3>
          <FamilyTime screens={screens} parentIntentId={parentIntentId} logger={logger} />
        </section>

        <section className="bank-card">
          <h3 className="bank-card__title">Certificates not yet paid</h3>
          {(o.openCertificates || []).length === 0 ? <Empty>None.</Empty> : (
            <ul className="bank-list bank-parent__approvals">
              {o.openCertificates.map((c) => (
                <CertificateRow key={c.id} cert={c} nameOf={nameOf} parentIntentId={parentIntentId} onChanged={reload} logger={logger} />
              ))}
            </ul>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="bank-app bank-app--parent" onPointerDownCapture={bump} onKeyDownCapture={bump}>
      <header className="bank-head">
        <h1 className="bank-head__name">Grown-up</h1>
        <Button variant="secondary" onClick={() => close('done')}>Done</Button>
      </header>
      <main className="bank-body">{body}</main>
    </div>
  );
}
