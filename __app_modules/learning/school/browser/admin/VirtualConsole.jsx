import SchoolAdminFrame from './SchoolAdminFrame.jsx';
import { IconCheck } from '@tabler/icons-react';
import { SchoolButton } from '../portal/SchoolButton.jsx';
import { SchoolSelect } from '../portal/SchoolSelect.jsx';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Badge, Card, Chip, Code, Group, Loader, NumberInput,
  Stack, Text, TextInput, Title,
} from '@mantine/core';
import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";
import { daylightApiResponse } from "#frontend/lib/api.mjs";
import { useRefreshableRead } from "#frontend/lib/hooks/useRefreshableRead.js";
import { useVisibleRefresh } from "#frontend/lib/hooks/useVisibleRefresh.js";
import "./VirtualConsole.scss";

/**
 * VirtualConsole — the human-drivable face of the School virtual hardware.
 *
 * The physical console (laser printer, thermal printer, barcode scanner,
 * TV/headset playback, OMR bubble-sheet reader) is not assembled and can never
 * be in CI. Phase E built a double for each device; this page drives them:
 * scan a code, watch the worksheet PDF appear, play media to completion, fill
 * in bubble answers, knock a printer offline, and see the loop respond.
 *
 * The backing routes exist ONLY when the doubles are wired
 * (`school.yml` → `virtualDevices: true`). When they are not, every call 404s
 * and this page says so rather than looking broken.
 *
 * @module Admin/School/VirtualConsole
 */

const API = '/api/v1/school/devices';
const POLL_MS = 3000;
/** Tokens the console can replay straight off the last receipt. */
const TOKEN_RE = /\bsch:[A-Za-z0-9._:-]+/g;
const PRINTER_FAULTS = [
  { label: 'Ready', value: 'none' },
  { label: 'Offline', value: 'offline' },
  { label: 'Jam', value: 'jam' },
];

/** @returns {Promise<any>} parsed body; throws with the router's `error` string. */
async function callApi(path, { method = 'GET', body } = {}) {
  const res = await daylightApiResponse(API + path, { method, data: body, withContentType: body !== undefined });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  if (!res.ok) {
    const err = new Error(parsed?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = parsed?.code;
    throw err;
  }
  return parsed;
}

/** Distinct `sch:` tokens in a receipt transcript, newest receipt first. */
function tokensFrom(captures) {
  const receipt = captures.find((c) => c.kind === 'thermal' && c.transcript);
  if (!receipt) return [];
  return [...new Set(receipt.transcript.match(TOKEN_RE) || [])];
}

/** Group a layout row's bubbles by the item that owns them. */
function itemsInRow(row) {
  const byItem = new Map();
  for (const choice of row.choices) {
    if (!byItem.has(choice.itemId)) byItem.set(choice.itemId, []);
    byItem.get(choice.itemId).push(choice);
  }
  return [...byItem.entries()].map(([itemId, choices]) => ({ itemId, choices }));
}

const toBinary = (mask) => mask.toString(2).padStart(12, '0');

export default function VirtualConsole() {
  const logger = useMemo(() => getLogger().child({ component: 'virtual-console' }), []);

  const [state, setState] = useState({ devices: null, captures: [], dispatches: [] });
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  const [scanCode, setScanCode] = useState('');
  const [captureKey, setCaptureKey] = useState('');
  const [advanceSeconds, setAdvanceSeconds] = useState(30);

  const [formId, setFormId] = useState('');
  const [layout, setLayout] = useState(null);
  const [answers, setAnswers] = useState({});
  const [ambiguous, setAmbiguous] = useState([]);
  const [blank, setBlank] = useState([]);
  const [lastSheet, setLastSheet] = useState(null);

  const readDevices = useCallback(async (isCurrent) => {
    try {
      const [status, captures, playback] = await Promise.all([
        callApi('/status'),
        callApi('/captures').catch(() => ({ captures: [] })),
        callApi('/playback').catch(() => ({ dispatches: [] })),
      ]);
      if (!isCurrent()) {
        logger.debug('refresh-superseded', {});
        return;
      }
      setState({
        devices: status.devices,
        captures: captures.captures || [],
        dispatches: playback.dispatches || [],
      });
      setEnabled(true);
      // Clear only our own failure. An action's error must survive the next
      // poll — otherwise "that fault was rejected" vanishes in three seconds.
      setError((prev) => (prev?.source === 'refresh' ? null : prev));
    } catch (err) {
      if (!isCurrent()) return;
      if (err.status === 404) {
        setEnabled(false);
        logger.warn('console-not-wired', { status: err.status });
      } else {
        setError({ source: 'refresh', message: err.message });
        logger.error('refresh-failed', { error: err.message, status: err.status });
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [logger]);

  const { reload: refresh, poll } = useRefreshableRead(readDevices);
  useVisibleRefresh({ intervalMs: POLL_MS, reload: refresh, poll });

  useEffect(() => {
    logger.info('mounted', {});
    refresh();
    return () => logger.info('unmounted', {});
  }, [logger, refresh]);

  /** Run one console action: log it, surface failures, refresh after. */
  const act = useCallback(async (action, path, options) => {
    setBusy(action);
    setError(null);
    logger.info('action-dispatch', { action, path, method: options?.method || 'GET' });
    try {
      const result = await callApi(path, options);
      logger.debug('action-ok', { action });
      await refresh();
      return result;
    } catch (err) {
      setError({ source: 'action', message: `${action}: ${err.message}` });
      logger.error('action-failed', { action, error: err.message, status: err.status, code: err.code });
      return null;
    } finally {
      setBusy(null);
    }
  }, [logger, refresh]);

  const doScan = useCallback((code) => {
    const trimmed = (code || '').trim();
    if (!trimmed) return;
    act('scan', '/scan', { method: 'POST', body: { code: trimmed, device: 'virtual-console' } });
    setScanCode('');
  }, [act]);

  const loadLayout = useCallback(async () => {
    const id = formId.trim();
    if (!id) return;
    setLayout(null);
    setAnswers({});
    setAmbiguous([]);
    setBlank([]);
    setLastSheet(null);
    const result = await act('omr-layout', `/omr/forms/${encodeURIComponent(id)}/layout`);
    if (result) setLayout({ ...result, formId: id });
  }, [act, formId]);

  const submitOmr = useCallback(async () => {
    const result = await act('omr-submit', '/omr/submit', {
      method: 'POST',
      body: { formId: layout.formId, answers, ambiguous, blank },
    });
    if (result?.sheet) {
      setLastSheet({
        ...result.sheet,
        formVersion: layout.formVersion,
        submitted: layout.layout.flatMap(row => itemsInRow(row).map(({ itemId }) => ({
          itemId,
          column: row.columnIndex,
          answer: ambiguous.includes(itemId) ? 'Ambiguous' : answers[itemId] ?? 'Blank',
        }))),
      });
    }
  }, [act, layout, answers, ambiguous, blank]);

  const toggleIn = (list, setList, itemId) => setList(
    list.includes(itemId) ? list.filter((x) => x !== itemId) : [...list, itemId],
  );

  const devices = state.devices || {};
  const tokens = tokensFrom(state.captures);
  const selectedCapture = state.captures.find((capture) => `${capture.kind}:${capture.id}` === captureKey);
  const capturePreviewUrl = selectedCapture
    ? `${API}/captures/${selectedCapture.kind}/${encodeURIComponent(selectedCapture.id)}`
    : null;

  return (
    <SchoolAdminFrame section="virtual-console" title="Virtual console"
      description="Exercise the simulated School devices." onRefresh={refresh} refreshing={loading}
      sectionPicker={!loading && enabled && (
        <label className="school-virtual-console__section-picker">
          Device area
          <SchoolSelect defaultValue="" onChange={(event) => {
            const id = event.currentTarget.value;
            if (!id) return;
            event.currentTarget.value = '';
            if (location.hash !== `#${id}`) location.hash = id;
            document.getElementById(id)?.focus();
          }}>
            <option value="">Jump to a section</option>
            <option value="virtual-scanner">Scanner</option>
            <option value="virtual-captures">Print captures</option>
            <option value="virtual-printers">Printers</option>
            <option value="virtual-playback">Playback</option>
            <option value="virtual-omr">Bubble sheets</option>
          </SchoolSelect>
        </label>
      )}>
      {loading ? <Loader aria-label="Loading virtual device status" /> : !enabled ? (
        <Alert color="yellow" title="Virtual device console is off">
          Set <Code>virtualDevices: true</Code> in <Code>school.yml</Code> and restart the backend to enable the simulated devices.
        </Alert>
      ) : (
        <>
          {error && (
            <Alert
              color="red"
              title={error.source === 'action' ? 'Action failed' : "Couldn't reach the console"}
              onClose={() => setError(null)}
              withCloseButton
            >
              {error.message}
            </Alert>
          )}

          <Card withBorder padding="md" id="virtual-scanner" component="section" tabIndex={-1}>
            <Title order={2} size="h5" mb="xs">Scanner</Title>
            <Group align="flex-end" gap="sm">
              <TextInput
                label="Code"
                placeholder="sch:… or any barcode"
                value={scanCode}
                className="school-virtual-console__scan-input"
                onChange={(e) => setScanCode(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') doScan(scanCode); }}
              />
              <SchoolButton
                variant="primary"
                disabled={!devices.scanner?.present || !scanCode.trim()}
                busy={busy === 'scan'}
                onClick={() => doScan(scanCode)}
              >
                Scan
              </SchoolButton>
            </Group>
            {tokens.length > 0 && (
              <Group gap="xs" mt="sm">
                <Text size="sm" c="dimmed">From the last receipt:</Text>
                {tokens.map((token) => (
                  <SchoolButton key={token} className="school-virtual-console__scan-token" variant="secondary" onClick={() => doScan(token)}>{token}</SchoolButton>
                ))}
              </Group>
            )}
            {devices.scanner?.lastScan && (
              <Text size="sm" c="dimmed" mt="xs">
                Last scan: <Code>{devices.scanner.lastScan.code}</Code> from {devices.scanner.lastScan.device}
                {' '}({devices.scanner.scans} total)
              </Text>
            )}
          </Card>

          <Card withBorder padding="md" id="virtual-captures" component="section" tabIndex={-1}>
            <Title order={2} size="h5" mb="xs">Print captures</Title>
            {state.captures.length === 0 ? <Text c="dimmed" size="sm">Nothing printed yet.</Text> : (
              <label className="school-virtual-console__capture-picker">
                Printed item
                <SchoolSelect
                  value={selectedCapture ? captureKey : ''}
                  onChange={(event) => {
                    setCaptureKey(event.target.value);
                    logger.debug('capture-selected', { key: event.target.value });
                  }}
                >
                  <option value="">Choose a capture</option>
                  {state.captures.map((capture) => (
                    <option key={`${capture.kind}:${capture.id}`} value={`${capture.kind}:${capture.id}`}>
                      {capture.kind === 'laser' ? 'Worksheet' : 'Receipt'} · {capture.title || capture.id}
                    </option>
                  ))}
                </SchoolSelect>
              </label>
            )}
            {selectedCapture && (
              <div className="school-virtual-console__capture-preview">
                <Text fw={600} size="sm">{selectedCapture.title || selectedCapture.id}</Text>
                {selectedCapture.kind === 'laser' ? (
                  <>
                    <a href={capturePreviewUrl} target="_blank" rel="noreferrer">Open worksheet PDF</a>
                    <iframe title={`Worksheet preview: ${selectedCapture.title || selectedCapture.id}`} src={capturePreviewUrl} />
                  </>
                ) : <pre className="school-virtual-console__transcript">{selectedCapture.transcript}</pre>}
              </div>
            )}
          </Card>

          <Card withBorder padding="md" id="virtual-printers" component="section" tabIndex={-1}>
            <Title order={2} size="h5" mb="xs">Printers</Title>
            <Group align="flex-start" gap="xl">
              {['laser', 'thermal'].map((device) => (
                <Stack key={device} gap={4}>
                  <Group gap="xs">
                    <Text fw={600} tt="capitalize">{device}</Text>
                    {devices[device]?.present
                      ? <Badge color={devices[device].fault ? 'red' : 'green'}>{devices[device].fault || 'ok'}</Badge>
                      : <Badge color="gray">not wired</Badge>}
                  </Group>
                  <Group gap="xs" role="group" aria-label={`Set ${device} printer state`}>
                    {PRINTER_FAULTS.map(({ label, value }) => {
                      const selected = (devices[device]?.fault || 'none') === value;
                      return (
                        <SchoolButton key={value} variant="secondary"
                          aria-pressed={selected}
                          disabled={!devices[device]?.present || busy === `fault-${device}`}
                          onClick={() => act(`fault-${device}`, '/fault', {
                            method: 'POST',
                            body: { device, fault: value === 'none' ? null : value },
                          })}>
                          {selected && <IconCheck size={15} aria-hidden="true" />}
                          {label}
                        </SchoolButton>
                      );
                    })}
                  </Group>
                </Stack>
              ))}
            </Group>
          </Card>

          <Card withBorder padding="md" id="virtual-playback" component="section" tabIndex={-1}>
            <Title order={2} size="h5" mb="xs">Playback</Title>
            {state.dispatches.length === 0 && <Text c="dimmed" size="sm">No dispatches yet.</Text>}
            <Stack gap="xs">
              {state.dispatches.map((d) => (
                <Group key={d.dispatchId} gap="sm" wrap="wrap" className="school-virtual-console__dispatch">
                  <Badge color={d.status === 'completed' ? 'green' : d.status === 'stopped' ? 'orange' : 'blue'}>
                    {d.status}
                  </Badge>
                  <Text size="sm" fw={600}>{d.target} · {d.contentId}</Text>
                  <Text size="sm" c="dimmed">{d.positionSec}/{d.durationSec}s{d.learnerId ? ` · ${d.learnerId}` : ''}</Text>
                  <SchoolButton
                    variant="secondary" disabled={d.status !== 'playing'}
                    busy={busy === `complete-${d.dispatchId}`}
                    onClick={() => act(`complete-${d.dispatchId}`, `/playback/${d.dispatchId}/complete`, { method: 'POST' })}
                  >
                    Complete
                  </SchoolButton>
                  <SchoolButton
                    variant="secondary" disabled={d.status !== 'playing'}
                    busy={busy === `interrupt-${d.dispatchId}`}
                    onClick={() => act(`interrupt-${d.dispatchId}`, `/playback/${d.dispatchId}/interrupt`, { method: 'POST' })}
                  >
                    Interrupt
                  </SchoolButton>
                  {d.status === 'playing' && (
                    <Group className="school-virtual-console__advance" align="flex-end" gap="xs">
                      <NumberInput size="xs" label="Advance by (seconds)" min={1} w={155}
                        value={advanceSeconds} onChange={(value) => setAdvanceSeconds(Number(value) || 1)} />
                      <SchoolButton variant="secondary" busy={busy === `advance-${d.dispatchId}`}
                        onClick={() => act(`advance-${d.dispatchId}`, `/playback/${d.dispatchId}/advance`, {
                          method: 'POST', body: { seconds: advanceSeconds },
                        })}>
                        Advance
                      </SchoolButton>
                    </Group>
                  )}
                </Group>
              ))}
            </Stack>

          </Card>

          <Card withBorder padding="md" id="virtual-omr" component="section" tabIndex={-1}>
            <Title order={2} size="h5" mb="xs">Bubble sheets</Title>
            <Group align="flex-end" gap="sm">
              <TextInput
                label="Form id" placeholder="wk-fractions-v1" value={formId}
                onChange={(e) => setFormId(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') loadLayout(); }}
              />
              <SchoolButton
                variant="secondary" disabled={!devices.omr?.forms || !formId.trim()}
                busy={busy === 'omr-layout'} onClick={loadLayout}
              >
                Load form
              </SchoolButton>
            </Group>

            {layout && (
              <Stack gap="xs" mt="md">
                <Text size="sm" c="dimmed">
                  {layout.formVersion} · {layout.layout.length} reader columns
                </Text>
                {layout.layout.flatMap((row) => itemsInRow(row).map(({ itemId, choices }) => (
                  <Group key={`${row.columnIndex}:${itemId}`} gap="xs" wrap="wrap" className="school-virtual-console__question">
                    <Text size="sm" fw={600} className="school-virtual-console__question-heading">
                      {itemId} <Text component="span" size="xs" c="dimmed">· column {row.columnIndex}</Text>
                    </Text>
                    <Chip.Group
                      multiple={false}
                      value={answers[itemId] ?? ''}
                      onChange={(value) => setAnswers((prev) => ({ ...prev, [itemId]: value }))}
                    >
                      <Group gap={4}>
                        {choices.map((choice) => (
                          <Chip key={choice.choice} className="school-virtual-console__choice" size="xs" value={choice.choice} disabled={blank.includes(itemId)}>
                            {choice.choice}
                          </Chip>
                        ))}
                      </Group>
                    </Chip.Group>
                    <SchoolButton
                      variant="secondary"
                      aria-pressed={ambiguous.includes(itemId)}
                      disabled={blank.includes(itemId) || choices.length < 2}
                      onClick={() => toggleIn(ambiguous, setAmbiguous, itemId)}
                    >
                      {ambiguous.includes(itemId) && <IconCheck size={15} aria-hidden="true" />}
                      Ambiguous
                    </SchoolButton>
                    <SchoolButton
                      variant="secondary"
                      aria-pressed={blank.includes(itemId)}
                      onClick={() => {
                        toggleIn(blank, setBlank, itemId);
                        setAnswers((prev) => { const next = { ...prev }; delete next[itemId]; return next; });
                        setAmbiguous((prev) => prev.filter((x) => x !== itemId));
                      }}
                    >
                      {blank.includes(itemId) && <IconCheck size={15} aria-hidden="true" />}
                      Blank
                    </SchoolButton>
                  </Group>
                )))}
                <Group mt="xs">
                  <SchoolButton busy={busy === 'omr-submit'} disabled={formId.trim() !== layout.formId} onClick={submitOmr}>
                    Feed sheet
                  </SchoolButton>
                </Group>
              </Stack>
            )}

            {lastSheet && (
              <Stack gap={4} mt="md" role="status">
              <Text size="sm" fw={600}>Result · {lastSheet.formVersion}</Text>
                <Text size="sm">
                  Sheet from <Code>{lastSheet.id}</Code>: {lastSheet.markedColumns}/{lastSheet.columns} columns marked
                </Text>
                <ul className="school-virtual-console__submitted">
                  {lastSheet.submitted.map(({ itemId, column, answer }) => (
                    <li key={`${column}:${itemId}`}>{itemId} · column {column}: <strong>{answer}</strong></li>
                  ))}
                </ul>
                <details className="school-admin__session-details">
                  <summary>Raw reader data (zero-based indexes)</summary>
                  <Code block>{lastSheet.marks.map((m, i) => `index ${i}: ${toBinary(m)}`).join('\n')}</Code>
                </details>
              </Stack>
            )}
          </Card>
        </>
      )}
    </SchoolAdminFrame>
  );
}
