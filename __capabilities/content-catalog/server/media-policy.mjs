// Public entry: the shared media allowlist (decide whether an item is inside a
// media policy) and the registry-backed evidence it reads. Used by voice
// satellites and phone dials. See application/MediaPolicyGate.mjs.
export { MediaPolicyGate, rulesFor } from './application/MediaPolicyGate.mjs';
export { RegistryMediaPolicyCatalog } from './adapters/RegistryMediaPolicyCatalog.mjs';
