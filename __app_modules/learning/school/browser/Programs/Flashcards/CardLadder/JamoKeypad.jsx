import { useState } from 'react';
import { TouchButton } from "../../../../../../../frontend/src/lib/ui/index.js";
import { useHangulTyping } from "../../../ime/HangulTypingProvider.jsx";
import "./JamoKeypad.scss";

/**
 * 두벌식 (two-set) rows (spec §6). Only these five consonants and two vowels
 * carry a Shift form — everything else on the board reads the same either
 * way. `[base, shift]` — `shift` is undefined where there is none.
 */
const ROW_1 = [
  ['ㅂ', 'ㅃ'], ['ㅈ', 'ㅉ'], ['ㄷ', 'ㄸ'], ['ㄱ', 'ㄲ'], ['ㅅ', 'ㅆ'],
  ['ㅛ'], ['ㅕ'], ['ㅑ'], ['ㅐ', 'ㅒ'], ['ㅔ', 'ㅖ'],
];
const ROW_2 = [['ㅁ'], ['ㄴ'], ['ㅇ'], ['ㄹ'], ['ㅎ'], ['ㅗ'], ['ㅓ'], ['ㅏ'], ['ㅣ']];
const ROW_3 = [['ㅋ'], ['ㅌ'], ['ㅊ'], ['ㅍ'], ['ㅠ'], ['ㅜ'], ['ㅡ']];

/**
 * On-screen 두벌식 jamo keypad (spec §6). A TOGGLE, not a detector — there is
 * no web API that tells a page a Bluetooth keyboard is attached, so this
 * component only knows HOW to type Korean by touch; `TypedItem` decides
 * WHEN it shows (the toggle button, the 10 s auto-open, the close-on-real-
 * keydown).
 *
 * Pointer activation fires on `onPointerDown` and calls
 * `preventDefault()` first: a `click` is preceded by the browser moving
 * focus to the button being pressed, and `offerJamo` / `offerBackspace` act
 * on `document.activeElement` — losing focus mid-tap would land every key on
 * nothing. Backspace and Enter get the same treatment so a run of taps never
 * bounces focus off the field.
 *
 * `focusTarget`, when given, is called immediately before every `offerJamo` /
 * `offerBackspace` — belt AND suspenders alongside `preventDefault()`. A tap
 * elsewhere between opens (Hear it, the toggle itself, TypedItem's own
 * auto-open refocus) can leave `document.activeElement` on something that is
 * not the field; `offerJamo`/`offerBackspace` act on whatever IS focused, so
 * without this a key can silently land on nothing even though the field is
 * right there on screen with the keypad open over it.
 */
export default function JamoKeypad({ open, onSubmit, onToggle, focusTarget, submitDisabled = false, onGiveUp = null, giveUpLabel = null, giveUpDisabled = false }) {
  const { offerJamo, offerBackspace, offerSpace } = useHangulTyping();
  const [shift, setShift] = useState(false);

  if (!open) return null;

  const jamoFor = (base, shifted) => (shift && shifted ? shifted : base);

  // Shift is a ONE-SHOT modifier: it releases the instant it is spent on a
  // jamo key, whether or not that key had a shifted form — a key with no
  // Shift variant (ㅗ, ㅋ, …) still consumes the modifier, the way a real
  // Shift+letter does even when the letter has no capital worth pressing it for.
  const pressKey = (base, shifted) => (event) => {
    event.preventDefault();
    focusTarget?.();
    offerJamo(jamoFor(base, shifted));
    if (shift) setShift(false);
  };
  const pressShift = (event) => { event.preventDefault(); setShift((s) => !s); };
  const pressBackspace = (event) => {
    event.preventDefault();
    focusTarget?.();
    offerBackspace();
    if (shift) setShift(false);
  };
  const pressSpace = (event) => {
    event.preventDefault();
    focusTarget?.();
    offerSpace?.();
    if (shift) setShift(false);
  };
  const pressSubmit = (event) => {
    event.preventDefault();
    if (shift) setShift(false);
    onSubmit?.();
  };
  const pressClose = (event) => { event.preventDefault(); onToggle?.(); };

  // A pointer press keeps the composing field focused. A native keyboard
  // or assistive click has no pointer press and still needs to activate a key.
  const keyActions = (press) => ({
    onPointerDown: press,
    onClick: (event) => { if (event.detail === 0) press(event); },
  });

  // A plain render function, deliberately NOT a component: declaring one
  // inside JamoKeypad's body would give it a fresh function identity every
  // render, and React treats each render's `<Key .../>` as a different
  // component type — remounting the button (and its DOM node) on every
  // keystroke instead of updating it in place.
  const renderKey = (base, shifted) => (
    <TouchButton
      key={base}
      variant={shift && shifted ? 'primary' : 'secondary'}
      className="wl-keypad__key"
      data-jamo={base}
      {...keyActions(pressKey(base, shifted))}
    >
      {jamoFor(base, shifted)}
    </TouchButton>
  );

  return (
    <div className="wl-keypad" role="group" aria-label="Korean keypad" data-testid="jamo-keypad">
      {onToggle && (
        <TouchButton
          variant="secondary"
          className="wl-keypad__close"
          aria-label="Close keypad"
          {...keyActions(pressClose)}
        >
          ✕
        </TouchButton>
      )}
      <div className="wl-keypad__row">
        {ROW_1.map(([base, shifted]) => renderKey(base, shifted))}
      </div>
      <div className="wl-keypad__row">
        {ROW_2.map(([base]) => renderKey(base))}
      </div>
      <div className="wl-keypad__row">
        <TouchButton
          variant={shift ? 'primary' : 'secondary'}
          className="wl-keypad__key wl-keypad__shift"
          aria-pressed={shift}
          aria-label="Shift"
          {...keyActions(pressShift)}
        >
          ⇧
        </TouchButton>
        {ROW_3.map(([base]) => renderKey(base))}
        <TouchButton
          variant="secondary"
          className="wl-keypad__key wl-keypad__backspace"
          aria-label="Backspace"
          {...keyActions(pressBackspace)}
        >
          ⌫
        </TouchButton>
      </div>
      <div className="wl-keypad__row wl-keypad__row--bottom">
        {/* Phrases (여우 두 마리) need a word gap the keypad can type. */}
        <TouchButton
          variant="secondary"
          className="wl-keypad__key wl-keypad__space"
          aria-label="Space"
          {...keyActions(pressSpace)}
        >
          Space
        </TouchButton>
        {onGiveUp && (
          <TouchButton variant="secondary" className="wl-keypad__give-up" disabled={giveUpDisabled} onClick={onGiveUp}>
            {giveUpLabel}
          </TouchButton>
        )}
        <TouchButton
          variant="primary"
          className="wl-keypad__enter wl-drill__forward"
          disabled={submitDisabled}
          {...keyActions(pressSubmit)}
        >
          Check
        </TouchButton>
      </div>
    </div>
  );
}
