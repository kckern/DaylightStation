/**
 * Plain words for an intent the device did not take: "The garage light didn't turn on".
 * The device's own name leads; a lower-case first letter reads as prose, a name that starts
 * with an acronym ("TV") is left alone.
 */
export function deviceWords(name, target, reason) {
  const label = String(name || 'device').trim() || 'device';
  const prose = /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
  const base = `The ${prose} didn't turn ${target}`;
  return reason ? `${base}: ${reason}` : base;
}
