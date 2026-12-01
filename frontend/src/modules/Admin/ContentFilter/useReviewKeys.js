import { useLayoutEffect, useRef, useState } from 'react';
import { useHotkey } from '../../../lib/hooks/useHotkey.js';

/**
 * The review station's keymap. One capture-phase listener on the document, so a key reaches the
 * station even while the video element (or a button, or a radio) has focus, and the page's
 * preventDefault stops the video reacting to it as well. Text entry is left alone, like useHotkey
 * (frontend/src/lib/hooks/useHotkey.js, whose single-key/no-shift grammar cannot say Shift+Tab or ?).
 *
 * handlers: fix(), nudge(bySec), moved(oldKey, newKey, verb), next, prev, togglePlay, replay, playWithout, verdict(verdict, reason), undo, effect(key),
 * refine(), refineAll(), rework(), help(), escape() -> true when it closed something, bleepLevel(delta),
 * retryPreview(), addPart(), save().
 *
 * Keymap (owner, 2026-11-21; ops design cf-journey): Space play/pause (always, even on a focused
 * button), Enter play the part with its effect, W without it, ← → seek 1 s (Shift 5 s), Page Up /
 * Page Down step parts (owner, 2026-11-30), F keep it filtered (approve), L let it play, E fix it
 * (A and X are retired and name their replacement via moved()), , . nudge the active handle 50 ms
 * (Shift 250 ms),
 * D redo (then 1-4 / Enter), U undo, R refine this part, Shift+R refine every rough filtered part,
 * M P B H K effect, [ ] bleep level, Shift+D rework flagged, ? keys, / add a part at the playhead,
 * S save the part being added (Esc cancels it). Bulk refine confirms first
 * when any target has hand-fixed timing.
 *
 * `partKeys: false` (the Approve tab, where no part card is on screen) keeps only Space, ? and Esc.
 */
const NON_TEXT_INPUT = new Set(['radio', 'checkbox', 'button', 'range', 'submit', 'reset', 'image', 'file', 'color']);
const REASONS = { 1: 'edges', 2: 'category', 3: 'action', 4: 'timing' };
const EFFECT_KEYS = new Set(['m', 'p', 'b', 'h', 'k']);
const REPEATABLE = new Set(['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);
/** ← → seek this many seconds; with Shift, SEEK_BIG_SEC. */
export const SEEK_SEC = 1;
export const SEEK_BIG_SEC = 5;
/** , and . nudge the active timing handle this many seconds; with Shift, NUDGE_BIG_SEC. */
export const NUDGE_SEC = 0.05;
export const NUDGE_BIG_SEC = 0.25;
/** -1 for , / <, 1 for . / >, else 0: the physical key (code) first, so Shift does not hide it. */
const nudgeDirOf = (e) => {
  if (e.code === 'Comma') return -1;
  if (e.code === 'Period') return 1;
  if (e.key === ',' || e.key === '<') return -1;
  if (e.key === '.' || e.key === '>') return 1;
  return 0;
};
/** Hook point for the per-film bleep level (Task 6): `[` lowers, `]` raises by this much. */
export const BLEEP_LEVEL_STEP = 0.05;

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
  if (tag !== 'INPUT') return false;
  if (NON_TEXT_INPUT.has(String(el.type).toLowerCase())) return false;
  // A closed read-only combobox (a Mantine Select) takes no typing; open, it uses the arrow keys.
  if (el.readOnly && el.getAttribute('aria-expanded') !== 'true') return false;
  return true;
}

export function useReviewKeys(handlers, { enabled = true, partKeys = true, redoOwner = null } = {}) {
  const ref = useRef(handlers);
  ref.current = handlers;
  const partKeysRef = useRef(partKeys);
  partKeysRef.current = partKeys;
  const activeRedoOwner = enabled && partKeys ? redoOwner : null;
  const redoRef = useRef(false);
  const redoOwnerRef = useRef(activeRedoOwner);
  const [redoOpen, setRedoOpen] = useState(false);
  const openRedo = (on) => { redoRef.current = on; setRedoOpen(on); };

  useLayoutEffect(() => {
    if (redoOwnerRef.current === activeRedoOwner) return;
    redoOwnerRef.current = activeRedoOwner;
    redoRef.current = false;
    setRedoOpen(false);
  }, [activeRedoOwner]);

  // One capture-phase listener on the document. Every skip rule lives in the handler below (typing
  // targets, open menus and dialogs, tabs and sliders), so the hook's own are off; only the
  // modifier and IME skips stay. The handler stands down when the station is disabled.
  useHotkey(null, (e) => {
    if (!enabled) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const h = ref.current;
    const { key } = e;
    // Single-letter keys match by physical key (KeyF) first, so they work under a non-Latin layout
    // (a Korean layout makes e.key ㄹ); the current e.key is the fallback (tests, synthetic events).
    const codeLetter = /^Key[A-Z]$/.test(e.code || '') ? e.code.slice(3).toLowerCase() : null;
    const lower = codeLetter || (key.length === 1 ? key.toLowerCase() : key);
    const active = document.activeElement;
    // An open dropdown (a Select listing its options) owns every key, Esc included: Esc closes it,
    // never the part being added behind it (review 2026-11-30).
    if (active?.getAttribute?.('aria-haspopup') === 'listbox' && active.getAttribute('aria-expanded') === 'true') return;
    if (key !== 'Escape' && isTypingTarget(active)) return;
    // Keep the station shortcuts quiet and leave native dialog navigation alone.
    if (h.helpOpen) {
      if (key === '?' || key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) h.escape?.();
      }
      return;
    }
    // An open menu (the header's ⋯) owns the keyboard: keys must not act behind it.
    // Esc included: it closes the menu and nothing else (it used to drop unsaved timing behind an
    // open menu, review 2026-11-22). The effect menu takes its own letters (EffectMenu.jsx).
    // A closed menu can stay in the document, so a menu counts while its target says it is expanded.
    if ([...(document.querySelectorAll?.('[role="menu"]') || [])].some(menu => {
      const target = document.getElementById(menu.getAttribute('aria-labelledby') || '');
      return target ? target.getAttribute('aria-expanded') === 'true' : menu.getClientRects().length > 0;
    })) return;
    // A modal owns the keyboard; a focused button keeps Space/Enter to press itself.
    if (key !== 'Escape' && (active?.closest?.('[role=dialog]') || e.target?.closest?.('[role=dialog]'))) return;
    // A focused rail tab (ReviewRail.jsx) or timing handle (TimingStrip.jsx) keeps the keys that move it.
    if ((active?.getAttribute?.('role') === 'tab' || active?.getAttribute?.('role') === 'slider') && (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End')) return;
    const take = (fn) => { e.preventDefault(); e.stopPropagation(); fn?.(); };
    // Space is the film's play/pause wherever focus is: a clicked button must not take it (it
    // outlined the page instead of pausing, owner 2026-11-21). The button loses focus too.
    if (key === ' ' && !redoRef.current) {
      if (e.repeat) return take();
      if (active?.tagName === 'BUTTON' || active?.getAttribute?.('role') === 'button') active.blur?.();
      return take(h.togglePlay);
    }
    // A focused button or link keeps Enter to press itself.
    if (key === 'Enter' && (active?.tagName === 'BUTTON' || active?.tagName === 'A' || active?.getAttribute?.('role') === 'button')) return;
    const nudgeDir = nudgeDirOf(e);
    if (e.repeat && !REPEATABLE.has(key) && !nudgeDir) { if (redoRef.current || key === ' ' || /^[a-z0-9?[\]]$/.test(lower)) take(); return; }

    if (redoRef.current) {
      if (key === 'Escape') return take(() => openRedo(false));
      if (REASONS[key]) return take(() => { openRedo(false); h.verdict?.('redo', REASONS[key]); });
      if (key === 'Enter') return take(() => { openRedo(false); h.verdict?.('redo', undefined); });
      return take(() => openRedo(false));
    }
    if (key === 'Escape') { if (h.escape?.()) take(); return; }
    if (key === '?') return take(h.help);
    if (!partKeysRef.current) return;
    if (key === 'Enter' && h.retryPreview) return take(h.retryPreview);
    if (key === 'PageDown') return take(h.next);
    if (key === 'PageUp') return take(h.prev);
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const by = (e.shiftKey ? SEEK_BIG_SEC : SEEK_SEC) * (key === 'ArrowLeft' ? -1 : 1);
      return take(() => h.seekBy?.(by));
    }
    if (key === 'Enter') return take(h.replay);
    if (nudgeDir) return take(() => h.nudge?.(nudgeDir * (e.shiftKey ? NUDGE_BIG_SEC : NUDGE_SEC)));
    if (key === '[') return take(() => h.bleepLevel?.(-BLEEP_LEVEL_STEP));
    if (key === ']') return take(() => h.bleepLevel?.(BLEEP_LEVEL_STEP));
    // / adds a part at the playhead; S saves the part being added (hand-added parts, owner 2026-11-30).
    if (key === '/') return take(h.addPart);
    if (lower === 's' && !e.shiftKey) return take(h.save);
    // F keeps it filtered, L lets it play, E fixes it (review UX redesign, spec decision 7). A and X
    // are retired: they only say where their verb went.
    if (lower === 'f' && !e.shiftKey) return take(() => h.verdict?.('approve', undefined));
    if (lower === 'l' && !e.shiftKey) return take(() => h.verdict?.('remove', undefined));
    if (lower === 'a') return take(() => h.moved?.('A', 'F', 'Keep it filtered'));
    if (lower === 'x') return take(() => h.moved?.('X', 'L', 'Let it play'));
    if (lower === 'r' && e.shiftKey) return take(h.refineAll);
    if (lower === 'r') return take(h.refine);
    if (lower === 'd' && e.shiftKey) return take(h.rework);
    if (lower === 'd') return take(() => openRedo(true));
    if (lower === 'u') return take(h.undo);
    if (lower === 'w') return take(h.playWithout);
    if (lower === 'e') return take(h.fix);
    // I and O: the part's in and out points at the playhead, as drafts (owner, 2026-11-22).
    if (lower === 'i') return take(h.markIn);
    if (lower === 'o') return take(h.markOut);
    if (EFFECT_KEYS.has(lower)) return take(() => h.effect?.(lower));
  }, {
    key: () => true, capture: true, allowRepeat: true, preventDefault: false,
    ignoreTypingTargets: false, ignoreDefaultPrevented: false, ignoreModal: false,
  });

  return { redoOpen, openRedo: () => openRedo(true), closeRedo: () => openRedo(false) };
}

export default useReviewKeys;
