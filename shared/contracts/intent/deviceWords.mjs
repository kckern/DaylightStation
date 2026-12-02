/**
 * Plain words for an intent the device did not take: "The garage light didn't turn on".
 * The device's own name leads and reads as prose: every capitalised word ("Garage Floodlight")
 * is lower-cased; a token that is an acronym ("TV", "LED") is left alone.
 */
export function deviceWords(name, target, reason) {
  const label = String(name || 'device').trim() || 'device';
  const prose = label.split(/(\s+)/).map((token) => /^[A-Z][a-z]/.test(token) ? token[0].toLowerCase() + token.slice(1) : token).join('');
  const base = `The ${prose} didn't turn ${target}`;
  return reason ? `${base}: ${reason}` : base;
}
