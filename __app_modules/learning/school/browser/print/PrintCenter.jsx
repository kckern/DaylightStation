import { SubmitButton } from '#frontend/lib/ui/SubmitButton.jsx';
import './PrintCenter.scss';
import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { useSchoolResource } from '../runtime/useSchoolResource.js';
import { useSchoolSurface } from '../portal/SchoolSurface.jsx';
import { useKeyedSubmission } from '#frontend/lib/ui/useKeyedSubmission.js';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * PrintCenter — a child finds a worksheet and prints it on the kitchen laser
 * printer, gated by the rolling page quota. Under budget prints straight away;
 * over budget files a request a grown-up approves. The parent surface (pending
 * approvals) shows only when an adult is the current user — a child can't
 * approve their own print.
 *
 * Dumb-ish: all policy is server-side (PrintService); this component reflects
 * the returned decision and the quota banner. Guests see the catalogue but the
 * print action tells them to sign in (the server also rejects a guest print).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { schoolLog } from "../schoolLog.js";
import { useSchoolProfile } from "../identity/SchoolProfileContext.jsx";
import EmptyState, { LoadingState } from "../home/EmptyState.jsx";

function useAdult(currentUser) {
  return useMemo(() => {
    if (!currentUser?.birthyear) return false;
    return new Date().getFullYear() - currentUser.birthyear >= 18;
  }, [currentUser]);
}

async function loadList(request) {
  const result = await request();
  return result?.ok && !Array.isArray(result.data)
    ? { ...result, ok: false, error: { kind: 'invalid-data' } } : result;
}

const worksheetUnavailable = worksheet => worksheet.available === false || worksheet.pages === null;
const REQUESTS_PREVIEW = 2;
const requestDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function PrintCenter() {
  const profile = useSchoolProfile();
  const { surfaceId, deviceId } = useSchoolSurface();
  const scope = JSON.stringify([surfaceId, deviceId, profile.currentUser?.id]);
  return (
    <SchoolActivityFrame title="Print worksheets" contentLabel="Worksheets and print requests">
      <PrintCatalogue key={scope} {...profile} />
    </SchoolActivityFrame>
  );
}

function requestStatusTime(request) {
  return String(request.sentAt ?? request.deniedAt ?? request.at ?? '');
}

function printRequestStatus(status) {
  if (status === 'sent') return 'Sent to printer';
  if (status === 'denied') return 'Request declined';
  return 'Waiting for a grown-up';
}

function PrintCatalogue({ currentUser, roster, openPicker }) {
  const schoolApi = useSchoolApi();
  const isAdult = useAdult(currentUser);
  const { surfaceId, deviceId, resourceStore } = useSchoolSurface();
  const userId = currentUser?.id;
  const scope = [surfaceId, deviceId, userId ?? null];
  const catalogue = useSchoolResource({
    key: [...scope, 'printables'], store: resourceStore,
    load: () => loadList(schoolApi.printables),
  });
  const allowance = useSchoolResource({
    key: [...scope, 'print-quota'], store: resourceStore, enabled: Boolean(userId),
    load: () => schoolApi.printQuota(userId),
  });
  const requests = useSchoolResource({
    key: [...scope, isAdult ? 'print-pending' : 'print-requests'], store: resourceStore, enabled: Boolean(userId),
    load: () => loadList(isAdult ? schoolApi.printPending : () => schoolApi.printRequests(userId)),
  });
  const printables = catalogue.data;
  const [search, setSearch] = useState('');
  const searchRef = useRef(null);
  const worksheetHeading = useRef(null);
  const allowanceResult = useRef(null);
  const requestsHeading = useRef(null);
  const worksheetHeadingId = useId();
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [requestUpdate, setRequestUpdate] = useState(null);
  const requestRefresh = useRef(null);
  const historyId = useId();
  const query = search.trim().toLocaleLowerCase();
  const matches = (printables ?? []).filter(worksheet => !query
    || `${worksheet.label} ${worksheet.subject ?? ''}`.toLocaleLowerCase().includes(query));
  const unavailableIds = new Set((printables ?? []).filter(worksheetUnavailable).map(worksheet => worksheet.id));
  const quota = allowance.stale ? null : allowance.data;
  const [settled, setSettled] = useState(() => new Set());
  const [newAsks, setNewAsks] = useState([]);
  const records = requests.data ?? [];
  const pending = isAdult ? records.filter(request => !settled.has(request.id)) : [];
  const unverified = requests.state === 'loading' || requests.stale || Boolean(requests.error);
  const myAsks = isAdult ? [] : [
    ...newAsks.filter(ask => unverified && !records.some(request => request.id === ask.id)),
    ...records,
  ].sort((left, right) => (
    Number(right.status === 'pending') - Number(left.status === 'pending')
    || requestStatusTime(right).localeCompare(requestStatusTime(left))
  ));
  const requestCounts = new Map();
  for (const request of myAsks) {
    requestCounts.set(request.printableId, (requestCounts.get(request.printableId) ?? 0) + 1);
  }
  const { pending: submitting, run } = useKeyedSubmission();
  const [feedback, setFeedback] = useState({});
  const [decision, setDecision] = useState(null);
  const decisionRef = useRef(null);
  const sentFrom = useRef(null);
  const availabilityTarget = useRef(null);
  const availabilityFocus = useRef(null);
  const report = (id, message) => setFeedback(current => ({ ...current, [id]: message }));
  const nameFor = (id) => roster.find((u) => u.id === id)?.name ?? id;

  useEffect(() => {
    if (!unverified) setNewAsks(current => current.length ? [] : current);
  }, [unverified, requests.lastSuccessAt]);

  useEffect(() => {
    if (decision && document.activeElement === document.body) decisionRef.current?.focus();
  }, [decision]);

  useLayoutEffect(() => {
    const action = sentFrom.current;
    if (!action) return;
    sentFrom.current = null;
    if (document.activeElement === action || document.activeElement === document.body) {
      action.closest('.school-print__card')?.querySelector('.school-print__feedback')?.focus();
    }
  }, [feedback]);

  useEffect(() => {
    if (catalogue.refreshing || !availabilityFocus.current) return;
    if (document.activeElement === document.body) {
      const target = availabilityFocus.current === 'catalogue' ? worksheetHeading : availabilityTarget;
      target.current?.focus();
    }
    availabilityFocus.current = null;
  }, [catalogue.refreshing, catalogue.lastSuccessAt, catalogue.error]);

  useEffect(() => {
    const previous = requestRefresh.current;
    if (!previous || requests.refreshing) return;
    requestRefresh.current = null;
    if (requests.error) {
      setRequestUpdate(null);
      return;
    }
    const changed = (requests.data ?? []).filter(request => previous.get(request.id) !== request.status);
    if (changed.length === 1) {
      setRequestUpdate({
        text: '1 request updated.',
        announcement: `${changed[0].label}: ${printRequestStatus(changed[0].status)}.`,
      });
    } else {
      setRequestUpdate({
        text: changed.length > 1 ? `${changed.length} print requests updated.` : 'No request changes.',
      });
    }
  }, [requests.refreshing, requests.data, requests.error]);

  const refreshMyRequests = () => {
    if (requests.refreshing || requestRefresh.current) return;
    requestRefresh.current = new Map(records.map(request => [request.id, request.status]));
    setRequestUpdate({ text: 'Checking for updates…' });
    requests.retry();
    allowance.retry();
  };

  const checkAvailability = (approvalId = 'catalogue') => {
    availabilityFocus.current = approvalId;
    catalogue.retry();
  };

  const onPrint = (p, button) => {
    if (!currentUser?.id) { openPicker(); return; }
    run('print', async () => {
      report(p.id, { kind: 'pending', text: 'Sending request…' });
      try {
        const { ok, data } = await schoolApi.requestPrint({ userId: currentUser.id, printableId: p.id, copies: 1 });
        if (!ok || !data) throw new Error('Print request failed');
        schoolLog.print(data.decision, { printableId: p.id, pages: data.pages });
        if (data.decision === 'printed') {
          if (document.activeElement === button) sentFrom.current = button;
          report(p.id, { kind: 'status', sent: true, text: 'Sent. Check the kitchen printer.' });
        }
        else if (data.decision === 'approval') {
          setDecision({ title: 'Request sent for approval', label: p.label });
          report(p.id, null);
          if (!isAdult && data.requestId) {
            setNewAsks(current => [
              { id: data.requestId, printableId: p.id, label: p.label, status: 'pending' },
              ...current.filter(request => request.id !== data.requestId),
            ]);
          }
        }
        else report(p.id, { kind: 'error', text: data.reason || 'This can’t be printed right now.' });
        allowance.retry();
        requests.retry();
      } catch {
        report(p.id, { kind: 'error', text: 'Couldn’t send the print request.', retry: true });
      }
    });
  };

  const onApprove = (req, approve) => {
    if (!currentUser?.id) return;
    const key = `approval:${req.id}`;
    run(key, async () => {
      report(key, { kind: 'pending', approve, text: 'Saving decision…' });
      try {
        const decide = approve ? schoolApi.approvePrint : schoolApi.denyPrint;
        const { ok } = await decide(req.id, currentUser.id);
        if (!ok) throw new Error('Approval decision failed');
        schoolLog.print(approve ? 'approve' : 'deny', { requestId: req.id });
        setDecision({ title: approve ? 'Sent to printer' : 'Request declined', label: req.label });
        report(key, null);
        setSettled(current => new Set(current).add(req.id));
        requests.retry();
      } catch {
        report(key, { kind: 'error', text: 'Couldn’t save your decision. Try again.' });
      }
    });
  };

  const canSearch = (printables?.length ?? 0) >= 6 || Boolean(search);
  const canJump = matches.length > 0 && (pending.length > 0 || myAsks.length > 0);

  return (
    <div className="school-print">
      {!currentUser?.id && (
        <div className="school-print__sign-in">
          <p>Sign in to preview or print a worksheet.</p>
          <SchoolButton variant="secondary" density="compact" onClick={openPicker}>Sign in</SchoolButton>
        </div>
      )}
      {quota && (
        <div className="school-print__quota" ref={allowanceResult} tabIndex={-1}>
          <span className="school-print__quota-count">{quota.remaining} of {quota.pagesPerWindow}</span>
          <span className="school-print__quota-label">pages available per {quota.windowMinutes ?? 60}-minute window</span>
        </div>
      )}
      <PrintReadError
        message="Couldn’t check your page allowance. School checks it when you send a worksheet."
        loadingMessage="Checking your page allowance…"
        resource={allowance} label="Check allowance again" resultRef={allowanceResult} fallbackRef={worksheetHeading} />
      {(canSearch || canJump) && <div className="school-print__browse-controls">
        {canSearch && <label className="school-print__search">
          Search by title or subject
          <input ref={searchRef} type="search" value={search} onChange={event => setSearch(event.target.value)} />
        </label>}
        {canJump && <SchoolButton variant="secondary" density="compact"
          onClick={() => {
            worksheetHeading.current?.scrollIntoView({ block: 'start' });
            worksheetHeading.current?.focus({ preventScroll: true });
          }}>
          {query ? 'View search results' : 'Browse worksheets'}
        </SchoolButton>}
      </div>}

      {decision && <div className="school-print__decision" role="status" ref={decisionRef} tabIndex={-1}>
        <strong>{decision.title}</strong>
        <span>{decision.label}</span>
      </div>}
      <PrintReadError showError={isAdult || !myAsks.length}
        message={requests.data?.length
          ? (isAdult ? 'Couldn’t refresh print requests. Reload to review the remaining requests.'
            : 'Couldn’t refresh print requests. The last known statuses are shown below.')
          : (requests.lastSuccessAt != null ? 'Couldn’t refresh print requests.' : 'Couldn’t load print requests.')}
        loadingMessage="Loading print requests…" resource={requests} label="Reload requests"
        resultRef={requestsHeading} fallbackRef={worksheetHeading} />
      {isAdult && pending.length > 0 && (
        <section className="school-print__approvals">
          <h2 className="school-print__approvals-heading" ref={requestsHeading} tabIndex={-1}>Print requests to review</h2>
          <ul className="school-print__approvals-list">
            {pending.map((req) => {
              const key = `approval:${req.id}`;
              const message = feedback[key];
              const savingApproval = message?.kind === 'pending' && message.approve;
              const savingDenial = message?.kind === 'pending' && !message.approve;
              const unavailable = unverified || submitting.has(key);
              return <li key={req.id} className="school-print__approval">
                <span className="school-print__approval-text">
                  <strong>{req.label}</strong>
                  <span className="school-print__card-meta">{nameFor(req.userId)} · {req.pages} {req.pages === 1 ? 'page' : 'pages'}</span>
                </span>
                <span className="school-print__approval-actions">
                  {unavailableIds.has(req.printableId)
                    ? <span className="school-print__ask-status">Worksheet unavailable</span>
                    : <PrintPreview id={req.printableId} label={req.label} />}
                  <span className="school-print__approval-decisions">
                    {unavailableIds.has(req.printableId) ? (
                      <SchoolButton variant="secondary" density="compact" disabled={catalogue.refreshing}
                        ref={availabilityFocus.current === req.id ? availabilityTarget : undefined}
                        onClick={() => checkAvailability(req.id)}>
                        {catalogue.refreshing ? 'Checking…' : 'Check availability'}
                      </SchoolButton>
                    ) : (
                      <SchoolButton variant="secondary" density="compact" className="school-print__approve"
                        ref={availabilityFocus.current === req.id ? availabilityTarget : undefined}
                        disabled={!savingApproval && unavailable}
                        aria-disabled={savingApproval || undefined} aria-busy={savingApproval || undefined}
                        onClick={() => { if (!savingApproval) onApprove(req, true); }}>
                        {savingApproval ? 'Approving…' : 'Approve and print'}
                      </SchoolButton>
                    )}
                    <SchoolButton variant="plain" density="compact" className="school-print__deny" disabled={!savingDenial && unavailable}
                      aria-disabled={savingDenial || undefined} aria-busy={savingDenial || undefined}
                      onClick={() => { if (!savingDenial) onApprove(req, false); }}>
                      {savingDenial ? 'Declining…' : 'Deny'}
                    </SchoolButton>
                  </span>
                </span>
                <PrintFeedback message={message} />
              </li>;
            })}
          </ul>
        </section>
      )}

      {!isAdult && myAsks.length > 0 && (!query || requests.error) && (
        <section className="school-print__asks" data-testid="my-print-asks">
          <div className="school-print__catalogue-heading">
            <h2 className="school-print__approvals-heading" ref={requestsHeading} tabIndex={-1}>Your print requests</h2>
            <SchoolButton variant="secondary" density="compact"
              onClick={refreshMyRequests} aria-disabled={requests.refreshing || undefined}>
              Refresh requests
            </SchoolButton>
          </div>
          <p className="school-print__request-update" role="status">
            {requestUpdate?.announcement ? <>
              <span aria-hidden="true">{requestUpdate.text}</span>
              <span className="school-print__request-announcement">{requestUpdate.announcement}</span>
            </> : requestUpdate?.text}
          </p>
          {requests.error && <p className="school-print__request-warning" role="alert">
            Last known statuses shown. Refresh requests to print or ask again.
          </p>}
          {!query && <ul id={historyId} className="school-print__approvals-list">
            {(historyExpanded ? myAsks : myAsks.slice(0, REQUESTS_PREVIEW)).map((request) => (
              <li key={request.id} className={`school-print__ask is-${request.status}`}>
                <span className="school-print__approval-text">
                  <strong>{request.label}</strong>
                  {requestCounts.get(request.printableId) > 1 && Number.isFinite(Date.parse(request.at)) && (
                    <time className="school-print__card-meta" dateTime={request.at}>{requestDate.format(Date.parse(request.at))}</time>
                  )}
                </span>
                <span className="school-print__ask-status">{printRequestStatus(request.status)}</span>
              </li>
            ))}
          </ul>}
          {!query && myAsks.length > REQUESTS_PREVIEW && (
            <SchoolButton variant="plain" density="compact" className="school-print__history-toggle"
              aria-expanded={historyExpanded} aria-controls={historyId} onClick={() => setHistoryExpanded(value => !value)}>
              {historyExpanded ? 'Show fewer requests' : `Show all ${myAsks.length} requests`}
            </SchoolButton>
          )}
        </section>
      )}

      <PrintReadError message="Couldn’t load worksheets." loadingMessage="Loading worksheets…"
        initialLoadingLabel="worksheets" resource={catalogue} resultRef={worksheetHeading} />
      {catalogue.state === 'empty' && (
        <div className="school-print__empty-result" ref={worksheetHeading} tabIndex={-1}>
          <EmptyState
            icon="print"
            title="Nothing to print yet."
            hint="Worksheets appear here once a grown-up sets some up."
          />
        </div>
      )}
      {printables !== null && printables.length > 0 && (
        <section className="school-print__catalogue" aria-labelledby={worksheetHeadingId}>
          <div className="school-print__catalogue-heading">
            <h2 id={worksheetHeadingId} className="school-print__approvals-heading"
              ref={worksheetHeading} tabIndex={-1}>Worksheets</h2>
            {unavailableIds.size > 0 && !catalogue.error && !pending.some(req => unavailableIds.has(req.printableId)) && (
              <SchoolButton variant="secondary" density="compact" onClick={() => checkAvailability()}
                disabled={catalogue.refreshing} aria-busy={catalogue.refreshing || undefined}>
                {catalogue.refreshing ? 'Checking worksheets…' : 'Check again'}
              </SchoolButton>
            )}
          </div>
          {matches.length === 0 && <div className="school-print__no-matches">
            <p role="status">No worksheets match your search.</p>
            <SchoolButton variant="secondary" density="compact" onClick={() => { setSearch(''); searchRef.current?.focus(); }}>Clear search</SchoolButton>
          </div>}
          <ul className="school-print__grid">
            {matches.map((p) => {
              const unavailable = unavailableIds.has(p.id);
              const sending = feedback[p.id]?.kind === 'pending';
              const sentBefore = feedback[p.id]?.sent || myAsks.some(request => request.printableId === p.id && request.status === 'sent');
              const needsApproval = quota && p.pages != null && p.pages > quota.remaining;
              const printAction = !quota ? 'Send print request'
                : needsApproval ? (sentBefore ? 'Ask for another copy' : 'Ask to print')
                  : sentBefore ? 'Print another copy' : 'Print';
              const action = sending ? 'Sending…' : feedback[p.id]?.retry ? 'Try again' : printAction;
              const waiting = myAsks.some((request) => request.printableId === p.id && request.status === 'pending');
              return (
                <li key={p.id} className="school-print__card">
                  <div className="school-print__card-body">
                    <h3 className="school-print__card-label">{p.label}</h3>
                    <span className="school-print__card-meta">
                      {unavailable ? 'Unavailable to print' : p.pages != null ? `${p.pages} page${p.pages === 1 ? '' : 's'}` : 'Worksheet'}
                      {query && p.subject && <> · {p.subject}</>}
                    </span>
                  </div>
                  {currentUser?.id && !unavailable && (
                    <div className="school-print__card-actions">
                      <PrintPreview id={p.id} label={p.label} />
                      {waiting ? <span className="school-print__ask-status">Waiting for approval</span> : (
                        <SchoolButton variant="secondary" density="compact"
                          aria-label={`${action} ${p.label}`}
                          aria-disabled={sending || undefined} aria-busy={sending || undefined}
                          onClick={event => { if (!sending) onPrint(p, event.currentTarget); }}
                          disabled={!sending && (submitting.has('print') || (!isAdult && unverified))}>
                          {action}
                        </SchoolButton>
                      )}
                    </div>
                  )}
                  {unavailable && waiting && <span className="school-print__ask-status">Waiting for approval</span>}
                  <PrintFeedback message={feedback[p.id]} />
                </li>
              );
            })}
          </ul>
        </section>
      )}

    </div>
  );
}

function PrintPreview({ id, label }) {
  const schoolApi = useSchoolApi();
  if (!id) return null;
  return (
    <a className="school-print__preview"
      href={schoolApi.printablePreviewUrl(id)}
      target="_blank" rel="noreferrer" aria-label={`Preview ${label} PDF (opens in a new tab)`}>
      Preview PDF
    </a>
  );
}

function PrintReadError({
  message, resource, label = 'Try again', loadingMessage, initialLoadingLabel, resultRef, fallbackRef, showError = true,
}) {
  const [retrying, setRetrying] = useState(false);
  const restoreFocus = useRef(false);
  const loading = resource.state === 'loading' || resource.refreshing;

  useEffect(() => {
    if (!retrying || loading) return;
    setRetrying(false);
    if (!resource.error && restoreFocus.current && document.activeElement === document.body) {
      const result = resultRef.current ?? fallbackRef?.current;
      result?.scrollIntoView?.({ block: 'start' });
      result?.focus({ preventScroll: true });
    }
    restoreFocus.current = false;
  }, [retrying, loading, resource.error, resultRef, fallbackRef]);

  if (!(retrying && loading) && !(showError && resource.error)) {
    return initialLoadingLabel && resource.state === 'loading' ? <LoadingState label={initialLoadingLabel} /> : null;
  }

  return (
    <div className="school-print__error" data-pending={loading || undefined}>
      {loading ? <p role="status">{loadingMessage}</p> : <p role="alert">{message}</p>}
      <SubmitButton as={SchoolButton} type="button" variant="secondary" density="compact" pending={loading}
        onBlur={event => { if (event.relatedTarget) restoreFocus.current = false; }}
        onClick={event => {
          restoreFocus.current = document.activeElement === event.currentTarget;
          setRetrying(true);
          resource.retry();
        }}>
        {loading ? 'Loading…' : label}
      </SubmitButton>
    </div>
  );
}
function PrintFeedback({ message }) {
  return <div className="school-print__feedback" role="status" tabIndex={message?.sent ? -1 : undefined} data-tone={message?.kind}>
    {message?.text}
  </div>;
}
