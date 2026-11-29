import { useEffect, useRef } from 'react';

const isTypingTarget = (el) => {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
};

/**
 * Bind a keyboard shortcut such as 'mod+k', 'escape', '/', or a plain letter.
 * Launch shortcuts yield to focused modals and editable controls. Set
 * allowInInput to opt into editable controls. Escape can dismiss either.
 * Return false from the handler when no action is available.
 *
 * Options (every default keeps the behavior of a plain `useHotkey(combo, fn)`):
 * - allowInInput (false): also fire while an input, textarea, select or
 *   contenteditable has focus.
 * - ignoreTypingTargets (!allowInInput): the explicit form of the above.
 *   `false` fires from editable controls; focused modal dialogs still win.
 * - allowRepeat (false): fire on auto-repeat, for navigation while a key is held.
 * - code: also match a physical key (KeyboardEvent.code) across keyboard layouts.
 * - key: a function `(event) => boolean` that replaces the combo's key match,
 *   for "any letter from a dynamic list" or "any key". Pass `null` as the combo.
 *   A function can also be passed as the combo itself. Modifier gating still
 *   applies; the Escape exemption from typing/modal ownership does not.
 * - allowModifiers (false): skip the modifier gating, so the shortcut fires
 *   with or without Meta/Ctrl/Alt held ('mod+' still requires Meta or Ctrl).
 * - ignoreDefaultPrevented (true): skip events another handler already
 *   claimed. `false` handles them anyway.
 * - ignoreModal (true): skip events whose target or focus sits inside an
 *   aria-modal="true" ancestor. `false` fires there too, for screen-level
 *   remote and gamepad handlers that run while a dialog is open.
 * - ignoreComposing (true): skip events during IME composition. `false`
 *   fires on them too.
 * - capture (false): listen in the capture phase.
 * - target ('document'): 'document' or 'window'.
 * - preventDefault (true): call preventDefault unless the handler returns
 *   false. `false` never prevents the default action.
 * - stopPropagation (false): stop the event after the handler took it
 *   (the handler did not return false).
 */
export function useHotkey(combo, handler, {
  allowInInput = false, allowRepeat = false, code,
  capture = false, target = 'document', allowModifiers = false,
  stopPropagation = false, preventDefault = true,
  ignoreTypingTargets, ignoreDefaultPrevented = true, key: keyMatcher,
  ignoreModal = true, ignoreComposing = true,
} = {}) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const matcher = typeof keyMatcher === 'function' ? keyMatcher : typeof combo === 'function' ? combo : null;
  const matcherRef = useRef(matcher);
  matcherRef.current = matcher;
  const hasMatcher = Boolean(matcher);
  const skipTyping = ignoreTypingTargets ?? !allowInInput;
  const comboKey = typeof combo === 'string' ? combo : '';

  useEffect(() => {
    const [mod, key] = comboKey.includes('+') ? comboKey.split('+') : [null, comboKey];
    const wantMod = mod === 'mod';
    const wantKey = key.toLowerCase();
    const host = target === 'window' ? window : document;

    const onKey = (e) => {
      if ((ignoreDefaultPrevented && e.defaultPrevented) || (ignoreComposing && e.isComposing) || (e.repeat && !allowRepeat)) return;
      if (e.altKey && !allowModifiers) return;
      if (hasMatcher) {
        if (!matcherRef.current(e)) return;
      } else if (e.key.toLowerCase() !== wantKey && (!code || e.code !== code)) return;
      if (wantMod && !(e.metaKey || e.ctrlKey)) return;
      if (!wantMod && !allowModifiers && (e.metaKey || e.ctrlKey)) return;
      if (hasMatcher || wantKey !== 'escape') {
        const targets = [e.target, document.activeElement];
        const owned = targets.some(el => (ignoreModal && el?.closest?.('[aria-modal="true"]')) ||
          (skipTyping && isTypingTarget(el)));
        if (owned) return;
      }
      if (handlerRef.current(e) === false) return;
      if (preventDefault) e.preventDefault();
      if (stopPropagation) e.stopPropagation();
    };
    host.addEventListener('keydown', onKey, capture);
    return () => host.removeEventListener('keydown', onKey, capture);
  }, [comboKey, hasMatcher, skipTyping, allowRepeat, code, capture, target, allowModifiers,
    stopPropagation, preventDefault, ignoreDefaultPrevented, ignoreModal, ignoreComposing]);
}

export default useHotkey;
