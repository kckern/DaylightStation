import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { PhoneDialAdapter, dialedCode } from './PhoneDialAdapter.mjs';

const line = (n) => `ATA GS_ATA: USER.DEBUG  SIPStack(0)::snd_message:(1466)INVITE sips:${n}@sip.example.test:5061 SIP/2.0`;

describe('dialedCode', () => {
  it('reads an outgoing INVITE only', () => {
    expect(dialedCode(line('9942'), '99')).toBe('42');
    expect(dialedCode(line('5550100'), '99')).toBeNull();
    expect(dialedCode(line('99'), '99')).toBeNull();
    expect(dialedCode('receiveMessage:(4)INVITE sip:9942@192.0.2.1 SIP/2.0', '99')).toBeNull();
  });
});

describe('PhoneDialAdapter', () => {
  it('reports a code once, only from the configured host, and logs no datagram', async () => {
    const socket = Object.assign(new EventEmitter(), { bind: () => {}, close: () => {} });
    const codes = [];
    const logged = [];
    const log = (...args) => logged.push(args);
    new PhoneDialAdapter({
      port: 5514, prefix: '99', host: '192.0.2.2', createSocket: () => socket,
      onCode: (c) => codes.push(c), logger: { info: log, error: log },
    }).start();
    socket.emit('message', Buffer.from(line('9911')), { address: '192.0.2.66' });
    socket.emit('message', Buffer.from(line('9942')), { address: '192.0.2.2' });
    socket.emit('message', Buffer.from(line('9942')), { address: '192.0.2.2' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(codes).toEqual(['42']);
    expect(JSON.stringify(logged)).not.toContain('sip.example.test');
  });
});
