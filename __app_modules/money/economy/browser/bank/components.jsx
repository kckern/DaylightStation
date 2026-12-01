/**
 * Small pieces every bank screen uses: a person's face, a coin amount, a
 * stepper (a kiosk never asks for a typed number), a number that counts to its
 * new value, and a back bar.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import CoinIcon from '@/lib/icons/CoinIcon.jsx';
import GemIcon from '@/lib/icons/GemIcon.jsx';
import { DaylightMediaPath } from '@/lib/api.mjs';

/** A person's photo; initials only if the photo will not load. */
export function Face({ id, name, size = 'md' }) {
  const [broken, setBroken] = useState(false);
  const label = name || id || '';
  const initials = label.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  // Initials sit under the photo, so a slow photo shows a name, not a black disc.
  return (
    <span className={`bank-face bank-face--${size}`} data-person={id}>
      <span className="bank-face__initials" aria-label={broken || !id ? label : undefined} aria-hidden={broken || !id ? undefined : 'true'}>{initials}</span>
      {!broken && id && <img src={DaylightMediaPath(`/static/img/users/${id}`)} alt={label} onError={() => setBroken(true)} />}
    </span>
  );
}

/** The coin or gem for a currency. Any other currency draws as a gold-tinted coin. */
export function CurrencyIcon({ currency, size = '1.2em', label = null }) {
  if (currency === 'gems' || currency === 'gem') return <GemIcon size={size} label={label} />;
  return <CoinIcon metal={currency === 'silver' ? 'silver' : 'gold'} size={size} label={label} />;
}

/** "[coin] 20" — a whole number beside its icon; the icon carries the currency name. */
export function Amount({ currency, n, name, size = '1.2em', className = '' }) {
  return (
    <span className={`bank-amount bank-amount--${currency} ${className}`.trim()}>
      <CurrencyIcon currency={currency} size={size} label={name || currency} />
      <span className="bank-amount__n">{n}</span>
    </span>
  );
}

/**
 * A number that counts to its new value instead of jumping, so a child sees
 * coins leave and game time arrive. Reduced motion jumps at once.
 */
export function useTicker(target, ms = 900) {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target || !Number.isFinite(start) || !Number.isFinite(target)) { from.current = target; setShown(target); return undefined; }
    const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (still || typeof requestAnimationFrame === 'undefined') { from.current = target; setShown(target); return undefined; }
    let raf = 0; const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const v = Math.round(start + (target - start) * (1 - (1 - k) ** 3));
      from.current = v; setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return shown;
}

/**
 * How many: one big number between round − and +, and the jumps under it as
 * buttons of the same size: ±10 when the range is wide, and "All" (the most
 * allowed) so 147 coins is one tap, not fourteen.
 */
export function Stepper({ value, min = 0, max = Infinity, step = 1, bigStep = null, onChange, label, unit = null, all = true }) {
  const clamp = (v) => Math.min(max, Math.max(min, v));
  const big = bigStep || (max - min > 30 ? 10 : null);
  const canAll = all && Number.isFinite(max) && max - min > 3;
  return (
    <div className="bank-picker" role="group" aria-label={label}>
      <div className="bank-picker__row">
        <Button variant="secondary" className="bank-picker__step" aria-label={`${label} minus`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>−</Button>
        <output className="bank-picker__display" aria-live="polite" aria-label={label}>
          {value}{unit && <span className="bank-picker__unit"> {unit}</span>}
        </output>
        <Button variant="secondary" className="bank-picker__step" aria-label={`${label} plus`} disabled={value >= max} onClick={() => onChange(clamp(value + step))}>+</Button>
      </div>
      {(big || canAll) && (
        <div className="bank-picker__jumps">
          {big && <Button variant="secondary" className="bank-picker__jump" aria-label={`${label} minus ${big}`} disabled={value <= min} onClick={() => onChange(clamp(value - big))}>−{big}</Button>}
          {big && <Button variant="secondary" className="bank-picker__jump" aria-label={`${label} plus ${big}`} disabled={value >= max} onClick={() => onChange(clamp(value + big))}>+{big}</Button>}
          {canAll && <Button variant="secondary" className="bank-picker__jump" aria-label={`${label} all ${max}`} disabled={value >= max} onClick={() => onChange(max)}>All</Button>}
        </div>
      )}
    </div>
  );
}

/**
 * A currency as a thing you could pick up: the metal coin (or the gem), the
 * figure, and its name ("silver coins"). Money is the only colour on screen.
 */
export function CoinTile({ currency, n, word, size = 'md', tick = false }) {
  const shown = useTicker(n);
  const v = tick ? shown : n;
  return (
    <span className={`bank-coin-tile bank-coin-tile--${currency} bank-coin-tile--${size}${tick && shown !== n ? ' is-ticking' : ''}`}>
      <CurrencyIcon currency={currency} size="1.5em" label={word} />
      <span className="bank-coin-tile__n">{v}</span>
      <span className="bank-coin-tile__word">{word}</span>
    </span>
  );
}

/** A row of pick-one choices (a person, a currency, a plan). */
export function Choices({ options, value, onChange, label }) {
  return (
    <div className="bank-choices" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <Button key={o.value} variant="secondary" role="radio" aria-checked={o.value === value}
          aria-label={o.aria || undefined} className="bank-choices__opt" onClick={() => onChange(o.value)}>
          {o.label}
        </Button>
      ))}
    </div>
  );
}

export function ScreenHead({ title, onBack }) {
  return (
    <div className="bank-screen-head">
      <Button variant="secondary" onClick={onBack} aria-label="Back">‹ Back</Button>
      <h2 className="bank-screen-head__title">{title}</h2>
    </div>
  );
}

export function Empty({ children }) {
  return <p className="bank-empty">{children}</p>;
}

/**
 * A coin-moving screen while the household has paused spending: its picture
 * and one line, never a form a child fills in only to be told no.
 */
export function PausedScreen({ title, picture, onBack }) {
  return (
    <div className="bank-screen">
      <ScreenHead title={title} onBack={onBack} />
      <div className="bank-paused" role="status">
        <div className="bank-paused__pic">{picture}</div>
        <p className="bank-paused__text">Spending is paused. Ask a grown-up.</p>
      </div>
    </div>
  );
}
