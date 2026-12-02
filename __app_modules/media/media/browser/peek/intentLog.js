// peek/intentLog.js
// Logs an intent store event (peek/intent.js) as `peek.intent.<type>`
// {deviceId, control, target, actual, ms, …}.
import mediaLog from "../logging/mediaLog.js";

const INTENT_LOGS = {
  opened: 'peekIntentOpened',
  closed: 'peekIntentClosed',
  contradicted: 'peekIntentContradicted',
  timeout: 'peekIntentTimeout',
  superseded: 'peekIntentSuperseded',
};

export function logIntentEvent({ type, deviceId, control, target, actual, ms, outcome, reason, by }) {
  const name = INTENT_LOGS[type];
  if (!name) return;
  mediaLog[name]?.({
    deviceId, control, target, actual: actual ?? null, ms,
    ...(outcome ? { outcome } : {}), ...(reason ? { reason } : {}), ...(by !== undefined ? { by } : {}),
  });
}

export default logIntentEvent;
