// Order-independent identity of a destination: the screen ids, sorted and
// joined; This device (no screens) is 'local'.
export function aimKey(ids) {
  const list = ids ?? [];
  return list.length === 0 ? 'local' : [...list].sort().join(',');
}

export default aimKey;
