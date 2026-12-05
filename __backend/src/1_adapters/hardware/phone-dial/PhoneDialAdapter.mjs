/**
 * PhoneDialAdapter: hears an analog telephone adapter's syslog over UDP and
 * reports codes dialed after a prefix. It translates and nothing more.
 *
 * The syslog carries SIP account details, so a datagram is never logged,
 * stored, or passed on.
 *
 * TRANSPORT CAVEAT (2026-12-04): this adapter owns the UDP socket, so the ATA
 * must send its syslog straight to this server. An ATA has ONE syslog target,
 * so nothing else (a central collector such as VictoriaLogs, a second
 * consumer) can receive the same stream, and only one process here can bind
 * the port. Probably not the optimal pattern. The intended split is a generic
 * syslog receiver as a 0_system service with this file reduced to the
 * vendor-specific line parser subscribing to it, and an alternative source
 * that follows a collector instead. Collectors must not store these raw lines
 * unfiltered: they carry SIP account details.
 *
 * @module adapters/hardware/phone-dial/PhoneDialAdapter
 */
import dgram from 'node:dgram';

/** The code dialed after `prefix`, or null unless this is an outgoing INVITE for one. */
export function dialedCode(text, prefix) {
  const m = /snd_message:\(\d+\)\s*INVITE sips?:(\d+)(?:%23|#)?@/.exec(text);
  if (!m || !m[1].startsWith(prefix) || m[1].length === prefix.length) return null;
  return m[1].slice(prefix.length);
}

export class PhoneDialAdapter {
  #port; #prefix; #host; #onCode; #logger; #createSocket; #now; #repeatWindowMs;
  #socket = null;
  #seen = new Map();

  constructor({ port, prefix, host = null, onCode, logger = console,
    createSocket = () => dgram.createSocket('udp4'), now = Date.now, repeatWindowMs = 15000 }) {
    this.#port = port;
    this.#prefix = prefix;
    this.#host = host;
    this.#onCode = onCode;
    this.#logger = logger;
    this.#createSocket = createSocket;
    this.#now = now;
    this.#repeatWindowMs = repeatWindowMs;
  }

  start() {
    this.#socket = this.#createSocket();
    this.#socket.on('error', (err) => {
      this.#logger.error?.('phone.dial.socket_error', { port: this.#port, error: err.message });
      this.stop();
    });
    this.#socket.on('message', (buf, from) => this.#receive(buf, from));
    this.#socket.bind(this.#port, () => this.#logger.info?.('phone.dial.listening', { port: this.#port }));
    this.#socket.unref?.();
  }

  stop() {
    try { this.#socket?.close(); } catch { /* already closed */ }
    this.#socket = null;
  }

  #receive(buf, from) {
    if (this.#host && from?.address !== this.#host) return;
    const code = dialedCode(buf.toString('utf8'), this.#prefix);
    if (!code) return;
    // SIP sends the same INVITE again (authentication retry, resends).
    const last = this.#seen.get(code);
    this.#seen.set(code, this.#now());
    if (last !== undefined && this.#now() - last <= this.#repeatWindowMs) return;
    this.#logger.info?.('phone.dial.code', { code });
    Promise.resolve()
      .then(() => this.#onCode(code))
      .catch((err) => this.#logger.error?.('phone.dial.handler_failed', { code, error: err.message }));
  }
}

export default PhoneDialAdapter;
