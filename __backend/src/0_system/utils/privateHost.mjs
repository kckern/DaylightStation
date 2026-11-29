/**
 * Whether a host is one a client outside the house cannot reach, or one the backend must never be sent to on a
 * third party's say-so: loopback, private and link-local ranges, carrier-grade NAT, multicast, `.local`-style
 * names, a bare name, an IPv6 literal. Pure; used wherever a URL arrives from outside (image relays, thumbnails).
 * @param {string} hostname
 * @returns {boolean}
 */
export function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host || host.startsWith('[') || host.includes(':')) return true;
  if (!host.includes('.')) return true;
  if (/\.(local|localdomain|internal|lan|home|intranet|corp)$/.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return false;
}

export default isPrivateHost;
