/**
 * Small pieces every bank screen uses: a person's face, a coin amount, a
 * stepper (a kiosk never asks for a typed number) and a back bar.
 */
import { useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import CoinIcon from '@/lib/icons/CoinIcon.jsx';
import GemIcon from '@/lib/icons/GemIcon.jsx';
import { DaylightMediaPath } from '@/lib/api.mjs';

/** A person's photo; initials only if the photo will not load. */
export function Face({ id, name, size = 'md' }) {
  const [broken, setBroken] = useState(false);
  const label = name || id || '';
  const initials = label.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <span className={`bank-face bank-face--${size}`} data-person={id}>
      {broken || !id
        ? <span className="bank-face__initials" aria-label={label}>{initials}</span>
        : <img src={DaylightMediaPath(`/static/img/users/${id}`)} alt={label} onError={() => setBroken(true)} />}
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

/** − value + with big buttons; steps of `bigStep` too when the range is wide. */
export function Stepper({ value, min = 0, max = Infinity, step = 1, bigStep = null, onChange, label, unit = null }) {
  const clamp = (v) => Math.min(max, Math.max(min, v));
  const big = bigStep || (max - min > 30 ? 10 : null);
  return (
    <div className="bank-stepper" role="group" aria-label={label}>
      {big && <Button variant="secondary" aria-label={`${label} minus ${big}`} disabled={value <= min} onClick={() => onChange(clamp(value - big))}>−{big}</Button>}
      <Button variant="secondary" aria-label={`${label} minus`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>−</Button>
      <output className="bank-stepper__value" aria-live="polite" aria-label={label}>{value}{unit && <span className="bank-stepper__unit"> {unit}</span>}</output>
      <Button variant="secondary" aria-label={`${label} plus`} disabled={value >= max} onClick={() => onChange(clamp(value + step))}>+</Button>
      {big && <Button variant="secondary" aria-label={`${label} plus ${big}`} disabled={value >= max} onClick={() => onChange(clamp(value + big))}>+{big}</Button>}
    </div>
  );
}

/** A row of pick-one choices (currency, person, note). */
export function Choices({ options, value, onChange, label }) {
  return (
    <div className="bank-choices" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <Button key={o.value} variant={o.value === value ? 'primary' : 'secondary'} role="radio" aria-checked={o.value === value}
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
