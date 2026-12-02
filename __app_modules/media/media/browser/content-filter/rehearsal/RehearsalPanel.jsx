// The content-filter TV rehearsal in the Media remote's peek view: while the
// steered screen filters the film it plays, list the film's filtered parts,
// jump the TV 4 s before one, walk them with Next / Replay, and (a signed-in
// grown-up) flag a part's timing. Look-only otherwise: nothing else is edited
// from here. Keys (Enter jump, N next, R replay, F flag) work only while focus
// is inside the panel — the Media app has keys of its own.
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Group, Modal, Text } from '@mantine/core';
import { Button as DsButton } from '@/lib/ui/Button.jsx';
import { getUser, subscribeToken } from '../../../../../../frontend/src/lib/auth.js';
import { daylightApiResponse } from '../../../../../../frontend/src/lib/api.mjs';
import { PublicAuthContext } from '../../../../../../frontend/src/modules/Auth/PublicAuthContext.jsx';
import LoginScreen from '../../../../../../frontend/src/modules/Auth/LoginScreen.jsx';
import { useSessionController } from '../../controller/useSessionController.js';
import { usePlaybackPosition } from '../../controller/usePlaybackPosition.js';
import {
  copyState, flagBlock, jumpTarget, nextRow, passedOut, rowFlag, shouldShow,
} from './rehearsalModel.mjs';
import { useRehearsal, rehearsalLog as log } from './useRehearsal.js';
import './RehearsalPanel.scss';

const GROWN_UP = new Set(['parent', 'guardian', 'admin', 'sysadmin', 'owner']);

/** A token user with a grown-up role. The server is the real gate. */
function readGrownUp() {
  try {
    const roles = getUser()?.roles;
    return Array.isArray(roles) && roles.some((r) => GROWN_UP.has(r));
  } catch { return false; }
}
function useGrownUp() {
  return useSyncExternalStore(subscribeToken, readGrownUp, () => false);
}

/** h:mm:ss, always with the hour: a film's parts read alike. */
export function clock(s) {
  const t = Math.max(0, Math.floor(s ?? 0));
  const h = Math.floor(t / 3600);
  const m = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
  const sec = String(t % 60).padStart(2, '0');
  return `${h}:${m}:${sec}`;
}

const EFFECT_WORDS = { mute: 'Mute', bleep: 'Bleep', skip: 'Skip', blur: 'Blur', black: 'Black', hide: 'Hide', cut: 'Cut' };
const effectWord = (e) => (e ? EFFECT_WORDS[e] ?? `${e[0].toUpperCase()}${e.slice(1)}` : '');

/** LoginScreen reads the household's public sign-in context; reuse the page's own when there is one. */
function useSignInContext(open) {
  const outer = useContext(PublicAuthContext);
  const [own, setOwn] = useState(null);
  const read = useCallback(async () => {
    setOwn((prev) => ({ data: prev?.data ?? null, error: null, pending: true, reload: read }));
    try {
      const res = await daylightApiResponse('/api/v1/auth/context');
      if (!res.ok) throw new Error('The household sign-in could not be read.');
      const { needsSetup, setupAdmin, householdName } = await res.json();
      setOwn({ data: { needsSetup: !!needsSetup, setupAdmin: setupAdmin ?? null, householdName: householdName ?? null }, error: null, pending: false, reload: read });
    } catch (error) {
      setOwn({ data: null, error, pending: false, reload: read });
    }
  }, []);
  useEffect(() => { if (open && !outer && !own) void read(); }, [open, outer, own, read]);
  return outer ?? own ?? { data: null, error: null, pending: true, reload: read };
}

function SignInModal({ opened, onClose }) {
  const ctx = useSignInContext(opened);
  return (
    <Modal opened={opened} onClose={onClose} title="Sign in to flag" centered className="cf-rehearsal-signin" data-testid="cf-rehearsal-signin">
      <PublicAuthContext.Provider value={ctx}>
        <LoginScreen onLogin={onClose} />
      </PublicAuthContext.Provider>
    </Modal>
  );
}

export function RehearsalPanel({ deviceId, snapshot, onCommand }) {
  if (!shouldShow(snapshot)) return null;
  // Keyed on the film: the part in hand and the last jump belong to one film.
  const film = String(snapshot.filter.contentId).replace(/^plex:/, '');
  return <RehearsalBody key={film} deviceId={deviceId} snapshot={snapshot} onCommand={onCommand} />;
}

function RehearsalBody({ deviceId, snapshot, onCommand }) {
  const filter = snapshot.filter;
  const { transport, controller } = useSessionController({ deviceId });
  // Where the TV actually is, extrapolated at 1 Hz between heartbeats (the ~5 s
  // heartbeat alone can step over a short part without ever landing in it).
  // Not the seek bar's drawn position: that holds a seek's target until the TV
  // confirms it, and a part must only count once the TV is really in it.
  const actualSource = useMemo(
    () => (controller?.actualPosition ? { position: controller.actualPosition } : controller),
    [controller],
  );
  const live = usePlaybackPosition(actualSource);
  const hasLiveClock = typeof actualSource?.position?.get === 'function';
  const {
    review, rows, status, reload, checked, markChecked, startOver, flag, unflag,
  } = useRehearsal({ contentId: filter.contentId, deviceId });
  const signedIn = useGrownUp();
  const [handId, setHandId] = useState(null);
  const lastIn = useRef(null);
  // Checked only after the TV is seen inside the part's run-up: a position
  // reported before the seek landed (past the part) must not count.
  const armed = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [signingIn, setSigningIn] = useState(false);

  const hand = rows.find((r) => r.id === handId) ?? null;
  const copy = copyState(review, filter);
  const block = flagBlock(review, { signedIn, copy });
  const total = rows.length;
  const checkedCount = rows.filter((r) => checked.has(r.id)).length;

  const jump = useCallback((row, via) => {
    if (!row) return;
    const at = jumpTarget(row);
    setHandId(row.id);
    lastIn.current = row.in;
    armed.current = false;
    setError(null);
    log.info('content_filter.rehearsal.jump', { rowId: row.id, via });
    Promise.resolve(onCommand('seekAbs', () => transport.seekAbs?.(at), at))
      .then((result) => {
        // Play only after a seek that was not refused: a failed seek must not start the film where it was.
        if (result?.ok === false) return undefined;
        return onCommand('play', () => transport.play?.());
      })
      .catch(() => { /* the transport shows its own failure */ });
  }, [onCommand, transport]);

  const upNext = useMemo(() => {
    if (handId == null) return rows[0] ?? null;
    if (rows.some((r) => r.id === handId)) return nextRow(rows, handId);
    // The part in hand left the list on a reload: go on from where the last jump was.
    return rows.find((r) => r.in > (lastIn.current ?? -Infinity)) ?? null;
  }, [rows, handId]);

  const position = hasLiveClock && live?.ts ? live.seconds : snapshot.position;
  useEffect(() => {
    if (!hand || !Number.isFinite(position)) return;
    if (!armed.current) {
      if (position >= jumpTarget(hand) - 1 && position < hand.out) armed.current = true;
      return;
    }
    if (passedOut(hand, position)) markChecked(hand.id);
  }, [hand, position, markChecked]);

  const doFlag = useCallback(async () => {
    if (!hand || busy) return;
    if (!signedIn && block === 'Sign in to flag') { setSigningIn(true); return; }
    if (block) return;
    setBusy(true); setError(null);
    try { await flag(hand); }
    catch (e) {
      if (e.status === 401) setSigningIn(true);
      setError({ status: e.status, text: e.message });
    } finally { setBusy(false); }
  }, [hand, busy, signedIn, block, flag]);

  const doUnflag = useCallback(async (row) => {
    setBusy(true); setError(null);
    try { await unflag(row); }
    catch (e) { setError({ status: e.status, text: e.message }); }
    finally { setBusy(false); }
  }, [unflag]);

  const handFlag = hand ? rowFlag(hand) : null;
  const signInOnly = block === 'Sign in to flag';
  const flagDisabled = !hand || busy || handFlag === 'tv' || (!!block && !signInOnly);
  const reason = !hand ? 'Jump to a part to flag its timing'
    : handFlag === 'tv' ? null
    : block && !signInOnly ? block : null;

  const onKeyDown = (e) => {
    // The sign-in dialog is portalled, but its key events still bubble here.
    if (signingIn) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
    const k = e.key?.toLowerCase();
    if (k === 'n') { e.preventDefault(); jump(upNext, 'next'); }
    else if (k === 'r') { if (hand) { e.preventDefault(); jump(hand, 'replay'); } }
    else if (k === 'f') { if (hand && !flagDisabled) { e.preventDefault(); void doFlag(); } }
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section className="cf-rehearsal" data-testid="cf-rehearsal" aria-label="Filter rehearsal" onKeyDown={onKeyDown}>
      <header className="cf-rehearsal__head">
        <h3 className="cf-rehearsal__title" data-testid="cf-rehearsal-header">
          {['Filter rehearsal', filter.profile, `${checkedCount} of ${total} checked`].filter(Boolean).join(' · ')}
        </h3>
        {/* Said once: under Flag when it is the reason Flag is off, else here. */}
        {copy === 'mismatch' && reason !== block && (
          <Text size="sm" className="cf-rehearsal__note cf-rehearsal__note--warn" data-testid="cf-rehearsal-copy">
            This screen is playing a different copy; times may not line up
          </Text>
        )}
        {copy === 'unconfirmed' && (
          <Text size="sm" className="cf-rehearsal__note" data-testid="cf-rehearsal-copy">Copy unconfirmed</Text>
        )}
      </header>

      {status === 'failed' && !review && (
        <Group gap="xs" className="cf-rehearsal__state">
          <Text size="sm">The list of filtered parts could not be read.</Text>
          <Button size="compact-sm" variant="subtle" onClick={reload} data-testid="cf-rehearsal-retry">Try again</Button>
        </Group>
      )}
      {status === 'loading' && !review && <Text size="sm" className="cf-rehearsal__state">Reading the list…</Text>}
      {review && total === 0 && <Text size="sm" className="cf-rehearsal__state">The filter acts on no parts of this film.</Text>}

      {total > 0 && (
        <ol className="cf-rehearsal__list">
          {rows.map((row) => {
            const f = rowFlag(row);
            const isChecked = checked.has(row.id);
            const inHand = row.id === handId;
            return (
              <li key={row.id} className={`cf-rehearsal__row${inHand ? ' is-hand' : ''}${f === 'tv' || f === 'redo' ? ' has-note' : ''}`} data-testid={`cf-rehearsal-row-${row.id}`}>
                <DsButton
                  bare
                  className="cf-rehearsal__jump"
                  data-testid={`cf-rehearsal-jump-${row.id}`}
                  aria-current={inHand ? 'true' : undefined}
                  onClick={() => jump(row, 'tap')}
                >
                  <span className="cf-rehearsal__time">{clock(row.in)}</span>
                  <span className="cf-rehearsal__effect">{effectWord(row.effect)}</span>
                  <span className="cf-rehearsal__label">{row.label || row.category || row.kind || 'Part'}</span>
                </DsButton>
                <span className="cf-rehearsal__status">
                  {f === 'tv' && <span className="cf-rehearsal__flagged">Flagged on TV</span>}
                  {f === 'redo' && <span className="cf-rehearsal__waiting">Waiting for redo</span>}
                  {!f && isChecked && <span className="cf-rehearsal__check" aria-label="Checked">✓</span>}
                  {f === 'tv' && signedIn && (
                    <Button
                      size="compact-sm" variant="subtle" color="gray" disabled={busy}
                      data-testid={`cf-rehearsal-undo-${row.id}`}
                      onClick={() => doUnflag(row)}
                    >
                      Undo
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {error && (
        <div className="cf-rehearsal__error" role="alert" data-testid="cf-rehearsal-error">
          <Text size="sm">{error.text}</Text>
          {error.status === 409 && (
            <Button size="compact-sm" variant="light" data-testid="cf-rehearsal-error-reload" onClick={() => { setError(null); reload(); }}>
              Reload the list
            </Button>
          )}
        </div>
      )}

      {total > 0 && (
        <div className="cf-rehearsal__bar">
          <Group gap="xs" className="cf-rehearsal__walk">
            <Button className="cf-rehearsal__btn" variant="default" disabled={!upNext} onClick={() => jump(upNext, 'next')} data-testid="cf-rehearsal-next">
              Next
            </Button>
            <Button className="cf-rehearsal__btn" variant="default" disabled={!hand} onClick={() => jump(hand, 'replay')} data-testid="cf-rehearsal-replay">
              Replay
            </Button>
            <Button
              className="cf-rehearsal__btn"
              variant={signInOnly ? 'default' : 'light'}
              color={signInOnly ? 'gray' : 'yellow'}
              disabled={flagDisabled}
              loading={busy}
              onClick={doFlag}
              data-testid="cf-rehearsal-flag"
            >
              {signInOnly ? 'Sign in to flag' : 'Flag timing'}
            </Button>
          </Group>
          <Group gap="xs" className="cf-rehearsal__quiet">
            <Button size="compact-sm" variant="subtle" color="gray" onClick={reload} data-testid="cf-rehearsal-reload">Reload the list</Button>
            <Button size="compact-sm" variant="subtle" color="gray" disabled={checkedCount === 0} onClick={startOver} data-testid="cf-rehearsal-start-over">
              Start over
            </Button>
          </Group>
          {reason && <Text size="sm" className="cf-rehearsal__reason" data-testid="cf-rehearsal-flag-reason">{reason}</Text>}
        </div>
      )}

      <SignInModal opened={signingIn} onClose={() => setSigningIn(false)} />
    </section>
  );
}

export default RehearsalPanel;
