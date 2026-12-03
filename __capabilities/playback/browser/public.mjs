/** Explicit public surface; implementation remains owner-private. */
export { default, default as Player, PlayerOverlayLoading } from "./player/Player.jsx";
export { PlaybackQualityForm } from './player/components/PlaybackQualityForm.jsx';
export { PlaybackSurfaceProvider, usePlaybackSurface, inputFromScreenType, keyLabelsFromKeymap, levelingFromScreenConfig } from './player/PlaybackSurfaceContext.js';
// The makeup gain a screen's loudness leveling applies to an element (a factor; 1 when none).
export { appliedLevelingGain } from './player/lib/audioLeveling.js';

export { PlayerHeldCard } from './player/components/PlayerHeldCard.jsx';
export { heldRecoveryModel } from './player/lib/heldRecoveryModel.js';
