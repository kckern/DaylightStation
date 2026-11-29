import React from 'react';
import {FitnessGameGate} from './components/FitnessGameGate.jsx';
import { getWidgetRegistry } from "../../../../__capabilities/screen-host/browser/public.mjs";

// Auto-register modules into the unified widget registry
import * as FitnessChart from "./widgets/FitnessChart/index.jsx";
import * as CameraViewApp from "./widgets/CameraViewApp/index.jsx";
import * as JumpingJackGame from "./widgets/JumpingJackGame/index.jsx";
import * as ComponentShowcase from "./widgets/ComponentShowcase/index.jsx";
import * as PoseDemo from "./widgets/PoseDemo/index.jsx";
import * as VibrationApp from "./widgets/VibrationApp/index.jsx";
import * as SessionBrowserApp from "./widgets/SessionBrowserApp/index.jsx";
import * as FitnessSessionApp from "./widgets/FitnessSessionApp/index.jsx";
import * as CycleChallengeDemo from "./widgets/CycleChallengeDemo/index.jsx";
import * as CycleGame from "./widgets/CycleGame/index.jsx";
import * as SkylineGlider from "./widgets/SkylineGlider/index.jsx";
import * as SkylineInvaders from "./widgets/SkylineInvaders/index.jsx";
import * as SkylineInvadersSpike from "./widgets/SkylineInvadersSpike/index.jsx";
import * as DancePartyWidget from "./widgets/DancePartyWidget/index.jsx";
import * as FingerprintManager from "./widgets/FingerprintManager/index.jsx";
import * as EmulatorGame from "./widgets/EmulatorGame/index.jsx";
import * as FitnessInstruction from "./widgets/FitnessInstruction/index.jsx";
import * as Bank from "./widgets/Bank/index.jsx";

// Maps new fitness: registry keys to module definitions
const REGISTRY_KEYS = {
  'fitness:chart': FitnessChart,
  'fitness:camera': CameraViewApp,
  'fitness:jumping-jacks': JumpingJackGame,
  'fitness:showcase': ComponentShowcase,
  'fitness:pose-demo': PoseDemo,
  'fitness:vibration': VibrationApp,
  'fitness:session-browser': SessionBrowserApp,
  'fitness:session': FitnessSessionApp,
  'fitness:cycle-challenge-demo': CycleChallengeDemo,
  'fitness:cycle-game': CycleGame,
  'fitness:skyline-glider': SkylineGlider,
  'fitness:skyline-invaders': SkylineInvaders,
  'fitness:skyline-invaders-spike': SkylineInvadersSpike,
  'fitness:dance-party': DancePartyWidget,
  'fitness:fingerprint-manager': FingerprintManager,
  'fitness:emulator': EmulatorGame,
  'fitness:instruction': FitnessInstruction,
  'fitness:bank': Bank,
};

// Maps old manifest IDs to new registry keys
const LEGACY_ID_MAP = {
  'fitness_chart': 'fitness:chart',
  'camera_view': 'fitness:camera',
  'jumping_jack_game': 'fitness:jumping-jacks',
  'component_showcase': 'fitness:showcase',
  'pose_demo': 'fitness:pose-demo',
  'vibration_monitor': 'fitness:vibration',
  'session-browser': 'fitness:session-browser',
  'fitness_session': 'fitness:session',
  'cycle_challenge_demo': 'fitness:cycle-challenge-demo',
  'cycle_game': 'fitness:cycle-game',
  'skyline_glider': 'fitness:skyline-glider',
  'skyline_invaders': 'fitness:skyline-invaders',
  'skyline_invaders_spike': 'fitness:skyline-invaders-spike',
  'dance_party': 'fitness:dance-party',
  'fingerprint_manager': 'fitness:fingerprint-manager',
  'emulator': 'fitness:emulator',
  'fitness_instruction': 'fitness:instruction',
  'bank': 'fitness:bank',
};

// Register all modules into the unified widget registry
const registry = getWidgetRegistry();
const directlyGatedGames = new Set(['cycle_game', 'skyline_glider', 'skyline_invaders']);
for (const [key, mod] of Object.entries(REGISTRY_KEYS)) {
  const needsSundayGate = (mod.manifest?.category === 'games' || mod.manifest?.id === 'emulator')
    && !directlyGatedGames.has(mod.manifest.id);
  const Component = needsSundayGate
    ? function SundayGatedGame(props) {
      return React.createElement(FitnessGameGate, {moduleId:mod.manifest.id,label:mod.manifest.name,onClose:props.onClose}, React.createElement(mod.default, props));
    } : mod.default;
  registry.register(key, Component, mod.manifest);
}

// Dashboard widgets (screen-framework compatible, sibling modules)
import FitnessSessionsWidget from "./widgets/FitnessSessionsWidget/index.jsx";
import FitnessWeightWidget from "./widgets/FitnessWeightWidget/index.jsx";
import FitnessNutritionWidget from "./widgets/FitnessNutritionWidget/index.jsx";
import FitnessUpNextWidget from "./widgets/FitnessUpNextWidget/index.jsx";
import FitnessCoachWidget from "./widgets/FitnessCoachWidget/index.jsx";
import FitnessSessionDetailWidget from "./widgets/FitnessSessionDetailWidget/index.jsx";
import FitnessCalendarWidget from "./widgets/FitnessCalendarWidget/index.jsx";
import FitnessLongitudinalWidget from "./widgets/FitnessLongitudinalWidget/index.jsx";
import FitnessSuggestionsWidget from "./widgets/FitnessSuggestionsWidget/index.jsx";
import FitnessMomentumWidget from "./widgets/FitnessMomentum/index.jsx";

registry.register('fitness:sessions', FitnessSessionsWidget);
registry.register('fitness:weight', FitnessWeightWidget);
registry.register('fitness:nutrition', FitnessNutritionWidget);
registry.register('fitness:upnext', FitnessUpNextWidget);
registry.register('fitness:coach', FitnessCoachWidget);
registry.register('fitness:session-detail', FitnessSessionDetailWidget);
registry.register('fitness:calendar', FitnessCalendarWidget);
registry.register('fitness:longitudinal', FitnessLongitudinalWidget);
registry.register('fitness:suggestions', FitnessSuggestionsWidget);
registry.register('fitness:momentum', FitnessMomentumWidget);

// --- Bridge functions for existing consumers ---
// These accept old manifest IDs (e.g. 'fitness_chart') and resolve
// through the unified widget registry via the legacy ID map.

function resolveKey(moduleId) {
  if (!moduleId) return moduleId;
  if (LEGACY_ID_MAP[moduleId]) return LEGACY_ID_MAP[moduleId];
  // Tolerate hyphen/underscore variance in bare (non-namespaced) ids. Config and
  // manifests use underscores (e.g. `fingerprint_manager`), but a manifest id or a
  // hand-typed deep link may use hyphens (`fingerprint-manager`). Namespaced keys
  // (`fitness:...`) already match the registry directly and fall through unchanged.
  const underscored = moduleId.replace(/-/g, '_');
  if (LEGACY_ID_MAP[underscored]) return LEGACY_ID_MAP[underscored];
  return moduleId;
}

export const getModule = (moduleId) => registry.get(resolveKey(moduleId));

export const getModuleManifest = (moduleId) => registry.getMeta(resolveKey(moduleId));

export const listModules = () =>
  registry.list('fitness').map((key) => {
    const meta = registry.getMeta(key);
    return { id: meta?.id || key, ...meta };
  });
