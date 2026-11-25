// useHotkey options that reproduce a bare `window.addEventListener('keydown', fn)`:
// every key, auto-repeat, any modifier, typing targets, handled events, aria-modal
// dialogs and IME composition all reach the handler, and the hook never calls
// preventDefault itself (the handler does, key by key). TV-remote and gamepad
// screens use this so a dialog stacked over them does not silence the remote.
export const ANY_WINDOW_KEY = Object.freeze({
  key: () => true,
  target: 'window',
  allowRepeat: true,
  allowModifiers: true,
  ignoreTypingTargets: false,
  ignoreDefaultPrevented: false,
  ignoreModal: false,
  ignoreComposing: false,
  preventDefault: false,
});
