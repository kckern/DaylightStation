import { SCREEN_APP_IDS } from '../../../__capabilities/screen-host/portable/appIds.mjs';
import { DaylightAPI, DaylightMediaPath } from './api.mjs';

// App icon SVGs (Vite resolves these to hashed URLs)
import webcamIcon from '../assets/app-icons/webcam.svg';
import { gratitudeIcon } from '../../../__app_modules/personal/gratitude/browser/assets.mjs';
import wrapupIcon from "../../../__app_modules/household/home/browser/assets/wrap-up-icon.mjs";
import officeOffIcon from "../../../__app_modules/household/home/browser/assets/office-off-icon.mjs";
import keycodeIcon from '../assets/app-icons/keycode.svg';
import familySelectorIcon from '../assets/app-icons/family-selector.svg';
import glympseIcon from '../assets/app-icons/glympse.svg';
import websocketIcon from '../assets/app-icons/websocket.svg';
import { videocallIcon } from "../../../__app_modules/household/homeline/browser/assets.mjs";

// Optional participantLaunch: {consumer:{id,version}, outputSchema}; only an
// exact matching ready result is forwarded by AppContainer to that app.
export const APP_REGISTRY = {
  'webcam':          { label: 'Webcam',           icon: webcamIcon,         param: null, component: () => import('../modules/AppContainer/Apps/Webcam/Webcam.jsx') },
  'videocall':       { label: 'Video Call',       icon: videocallIcon,      param: { name: 'device' }, component: () => import("../../../__app_modules/household/homeline/browser/tv.mjs") },
  'gratitude':       { label: 'Gratitude & Hope', icon: gratitudeIcon,      param: null, component: () => import('../../../__app_modules/personal/gratitude/browser/public.mjs') },
  'wrapup':          { label: 'Wrap Up',          icon: wrapupIcon,         param: null, component: () => import("../../../__app_modules/household/home/browser/wrap-up.mjs") },
  'office_off':      { label: 'Office Off',       icon: officeOffIcon,      param: null, component: () => import("../../../__app_modules/household/home/browser/office-off.mjs") },
  'keycode':         { label: 'Key Test',         icon: keycodeIcon,        param: null, component: () => import('../modules/AppContainer/Apps/KeyTest/KeyTest.jsx') },
  'family-selector': { label: 'Family Selector',  icon: familySelectorIcon, param: { name: 'winner', options: 'household' }, component: () => import('../../../__capabilities/household-identity/browser/public.mjs') },
  'glympse':         { label: 'Glympse',          icon: glympseIcon,        param: { name: 'id' }, component: () => import('../modules/AppContainer/Apps/Glympse/Glympse.jsx') },
  'websocket':       { label: 'WebSocket',        icon: websocketIcon,      param: { name: 'topic' }, component: () => import('../modules/AppContainer/Apps/WebSocket/WebSocket.jsx') },
  'weekly-review':   { label: 'Weekly Review',    icon: null,               param: null, component: () => import("../../../__app_modules/personal/weekly-review/browser/widget.mjs") },
  'party-games':      { participantLaunch:{consumer:{id:'party-games',version:1},outputSchema:'party-games-launch-result/v1'}, label: 'Party Games',       icon: null,               param: { name: 'definitionId' }, component: () => import("../../../__app_modules/games/party-games/browser/widget.mjs") },
  'school':          { label: 'School',           icon: null,               param: null, component: () => import("../../../__app_modules/learning/school/browser/kiosk.mjs") },
  // The garage kid Bank on its own page, for testing: /app/bank, /app/bank/<child id>.
  'bank':            { label: 'Bank',             icon: null,               param: { name: 'person' }, component: () => import("../../../__app_modules/money/economy/browser/public.mjs").then((m) => ({ default: m.StandaloneBank })) },
  'controllers':     { label: 'Controllers',      icon: null,               param: null, component: () => import("../../../__app_modules/games/emulator/browser/bluetooth.mjs").then((m) => ({ default: m.ControllersApp })) },
};

/**
 * Lookup an app by ID.
 * @param {string} id - App identifier (e.g., 'webcam', 'family-selector')
 * @returns {object|null} Registry entry or null if not found
 */
export function getApp(id) {
  return SCREEN_APP_IDS.includes(id) ? APP_REGISTRY[id] || null : null;
}

/**
 * Return all apps as an array with id attached.
 * @returns {Array<{id: string, label: string, param: object|null, component: Function}>}
 */
export function getAllApps() {
  return Object.entries(APP_REGISTRY).map(([id, entry]) => ({ id, ...entry }));
}

/**
 * Fuzzy-match against label and id, returns matching entries with id attached.
 * @param {string} query - Search string
 * @returns {Array<{id: string, label: string, param: object|null, component: Function}>}
 */
export function searchApps(query) {
  if (!query) return [];
  const q = query.toLowerCase();
  return Object.entries(APP_REGISTRY)
    .filter(([id, entry]) =>
      id.toLowerCase().includes(q) || entry.label.toLowerCase().includes(q)
    )
    .map(([id, entry]) => ({ id, ...entry }));
}

/**
 * Parse an app input string like "app:family-selector/user_2" into structured data.
 * @param {string} input - Raw input (e.g., "app:family-selector/user_2")
 * @returns {{ appId: string, paramValue: string|null, label: string, paramName: string|null, fullId: string }|null}
 */
export function resolveAppDisplay(input) {
  if (!input || !input.startsWith('app:')) return null;
  const rest = input.slice(4).trim(); // strip "app:" and whitespace
  const slashIdx = rest.indexOf('/');
  const appId = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const paramValue = slashIdx === -1 ? null : rest.slice(slashIdx + 1) || null;
  const entry = APP_REGISTRY[appId];
  if (!entry) return null;
  return {
    appId,
    paramValue,
    label: entry.label,
    paramName: entry.param?.name || null,
    fullId: input,
  };
}

const OPTION_RESOLVERS = {
  household: async ({ signal } = {}) => {
    const data = await DaylightAPI('/api/v1/gratitude/bootstrap', {}, 'GET', { signal });
    return (data.users || []).map(u => ({
      value: u.id,
      label: u.group_label || u.name || u.id,
      thumbnail: DaylightMediaPath(`/static/img/users/${u.id}`),
    }));
  },
};

/**
 * Resolve param options for dropdowns or return null for free-text params.
 * @param {object|null} param - The param descriptor from a registry entry
 * @returns {Promise<Array<{value: string, label: string}>|null>}
 */
export async function resolveParamOptions(param, { signal } = {}) {
  if (!param?.options) return null;
  if (param.options.includes(',')) {
    return param.options.split(',').map(v => ({ value: v.trim(), label: v.trim() }));
  }
  const resolver = OPTION_RESOLVERS[param.options];
  return resolver ? resolver({ signal }) : null;
}
