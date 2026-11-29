import React, {useLayoutEffect, useRef} from 'react';
import './TVActionDialog.css';
import {getActionBus} from '../../../../__capabilities/screen-host/browser/input.mjs';

const reveal = control => control?.scrollIntoView?.({block:'nearest', inline:'nearest'});
const focus = control => { control?.focus(); reveal(control); };

/**
 * A visible dialog owns semantic and keyboard input until it unmounts.
 *
 * Layout effects, not passive ones: focus and the input capture must be in place
 * in the same commit that puts the dialog on screen. A passive effect runs a task
 * later, so a press arriving in between (a remote held down, a busy device) went
 * to whatever owned input before — the dialog was visible but deaf.
 */
export function TVActionDialog({children, label, onBack, focusKey, role='dialog'}) {
  const root = useRef(null);
  const back = useRef(onBack);
  back.current = onBack;
  useLayoutEffect(() => { focus(root.current?.querySelector('[data-tv-scroll], button:not(:disabled)')); }, [focusKey]);
  useLayoutEffect(() => {
    const perform = key => {
      if (['Escape','GoBack','BrowserBack'].includes(key)) { back.current?.(); return; }
      const controls = [...root.current.querySelectorAll('[data-tv-scroll], button:not(:disabled)')];
      if (!controls.length) return;
      const current = controls.indexOf(document.activeElement);
      const focused = controls[current];
      // The viewport can shrink while focus stays on the same inner scroll region.
      reveal(focused);
      if (focused?.hasAttribute('data-tv-scroll') && ['ArrowUp','ArrowDown'].includes(key)) {
        const max = Math.max(0, focused.scrollHeight - focused.clientHeight);
        const next = Math.max(0, Math.min(max, focused.scrollTop + (key === 'ArrowDown' ? 1 : -1) * Math.max(1, focused.clientHeight * .8)));
        if (next !== focused.scrollTop) { focused.scrollTop = next; return; }
      }
      if (['Enter',' ','GamepadA','GamepadStart','MediaPlayPause'].includes(key)) { if (focused?.tagName === 'BUTTON') focused.click(); return; }
      const step = ['ArrowUp','ArrowLeft'].includes(key) ? -1 : 1;
      focus(controls[(current + step + controls.length) % controls.length]);
    };
    const keys = ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter',' ','GamepadA','GamepadStart','MediaPlayPause','Escape','GoBack','BrowserBack'];
    const handle = event => {
      if (!root.current || (event.target instanceof Node && !root.current.contains(event.target))) return;
      const key = event.keyCode === 4 ? 'Escape' : event.key;
      if (!keys.includes(key)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat) perform(key);
    };
    const release = getActionBus().capture(['navigate','select','escape'], (action, payload) => {
      if (!root.current) return false;
      const direction = {up:'ArrowUp',down:'ArrowDown',left:'ArrowLeft',right:'ArrowRight'}[payload?.direction];
      if (action === 'navigate' && !direction) return false;
      perform(action === 'navigate' ? direction : action === 'select' ? 'Enter' : 'Escape');
      return true;
    });
    window.addEventListener('keydown',handle,true);
    return () => { release(); window.removeEventListener('keydown',handle,true); };
  }, []);
  return <div ref={root} className="tv-action-dialog" role={role} aria-label={label}><div className="tv-action-dialog__panel">{children}</div></div>;
}
