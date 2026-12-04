import { SchoolButton } from '../../portal/SchoolButton.jsx';
import Popover from "./Popover.jsx";

/**
 * The one pacing knob: new sentences admitted per day (design §1).
 *
 * The whole scheduler has exactly this parameter — no ease factors, no
 * intervals. The steps mirror the 2016 dropdown, which ran 2 to 100; anything
 * finer is false precision for a number the learner tunes by feel.
 *
 * Presentational, and logs nothing: a limit is only really changed once the
 * server has taken it, so the record (from → to, and any refusal) is written by
 * the program shell's `onPacing`, which is the side of the call that knows.
 */
const STEPS = [2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];

export default function PacingControl({ value, onChange, pendingValue = null }) {
  return (
    <Popover label={pendingValue != null ? `Saving ${pendingValue} / day…` : `${value ?? '—'} / day`}
      ariaLabel="New sentences per day" busy={pendingValue != null}>
      {(close) => (
        <div className="lang-pacing" role="none">
          <ul className="lang-menu" role="none">
          {STEPS.map((step) => (
            <li key={step} role="none">
              <SchoolButton variant="plain"
                type="button"
                role="menuitemradio"
                aria-checked={step === value}
                className={`lang-menu__item${step === value ? ' is-selected' : ''}`}
                onClick={() => { close(); if (step !== value) onChange(step); }}
              >
                {step}
              </SchoolButton>
            </li>
          ))}
          </ul>
        </div>
      )}
    </Popover>
  );
}
