import { createServer, type AddressInfo } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as tailscale from '../adapters/tailscale.js';
import { directTarget, routeKindOf, socketOptions, TAILSCALE_OFF, target, usableTargets, type Target } from '../t3-host/address.js';
import { HostError, Unencrypted } from '../t3-host/types.js';
import { exchange } from '../t3-host/transport.js';

const CONNECT = 'https://prod-0a1b2c3d4e5f6071.t3coderelay.com';
/** Hosts that only look like a machine's T3 Connect address. */
const LOOK_ALIKES = [
  'https://prod-0a1b2c3d4e5f6071.t3coderelay.com.example.net', 'https://example.net/prod-0a1b2c3d4e5f6071.t3coderelay.com',
  'https://prod-0a1b2c3d4e5f6071.t3coderelay.com@example.net', 'https://prod-0a1b2c3d4e5f6071.t3coderelay.co',
  'https://prod-0a1b2c3d4e5f6071.xt3coderelay.com', 'https://prod-0a1b2c3d4e5f6071-t3coderelay.com', 'https://a.prod-0a1b.t3coderelay.com',
  'https://prod-.t3coderelay.com', 'https://prod-studio.t3coderelay.com', 'https://dev-0a1b2c3d4e5f6071.t3coderelay.com',
  // The `c` in this one is a Cyrillic letter.
  'https://prod-0a1b2c3d4e5f6071.t3\u0441oderelay.com',
  'https://prod-0a1b2c3d4e5f6071.t3coderelay.com.', 'https://t3coderelay.com', 'https://relay.t3coderelay.com',
  // T3's own services are not machines.
  'https://app.t3.codes', 'https://relay.t3.codes', 'https://studio.t3.codes',
];

describe('Which addresses are a route to a machine', () => {
  it('names the route from the whole host name', () => {
    expect(routeKindOf('https://studio.example.ts.net')).toBe('tailscale');
    expect(routeKindOf('http://100.101.2.3:3773')).toBe('tailscale');
    expect(routeKindOf('http://192.168.1.20:3773')).toBe('lan');
    expect(routeKindOf('https://studio.local:3773')).toBe('lan');
    expect(routeKindOf(CONNECT)).toBe('t3_connect');
    // T3's own test and nightly builds use longer names.
    expect(routeKindOf('https://prod-0a1b2c3d4e5f60710a1b2c3d4e5f6071.t3coderelay.com')).toBe('t3_connect');
    expect(routeKindOf('http://127.0.0.1:3773')).toBe('local');
    for (const other of ['https://example.com', 'https://8.8.8.8', 'https://studio.example.ts.net.example.com', 'not a url', '']) {
      expect(routeKindOf(other), other).toBeNull();
    }
  });

  it.each(LOOK_ALIKES)('never takes %s for a machine', (url) => {
    expect(routeKindOf(url)).not.toBe('t3_connect');
    expect(() => target(url)).toThrow();
    expect(() => target(url, 't3_connect')).toThrow();
    expect(usableTargets([url])).toEqual([]);
  });

  it('takes T3 Connect over https on the usual port alone', () => {
    expect(target(CONNECT)).toEqual({ origin: CONNECT, kind: 't3_connect' });
    expect(target(CONNECT, 't3_connect', true)).toEqual({ origin: CONNECT, kind: 't3_connect' });
    for (const url of [CONNECT.replace('https', 'http'), CONNECT + ':8443', CONNECT + '/other']) {
      expect(() => target(url), url).toThrow();
      expect(() => target(url, undefined, true), url).toThrow();
    }
  });

  it('takes plain http with the yes of the person on a home network, and nowhere else', async () => {
    const without = (url: string, agreed?: true) => {
      try { return target(url, undefined, false, agreed); } catch (error) { return error; }
    };
    for (const url of ['http://192.168.1.20:3773', 'http://10.0.0.7:3773', 'http://172.16.4.2:3773', 'http://studio.local:3773', 'http://studio:3773']) {
      expect(without(url), url).toBeInstanceOf(Unencrypted);
      expect(without(url, true), url).toEqual({ origin: url, kind: 'lan', unencrypted: true });
    }
    // There is nothing to ask about these, and a yes changes nothing.
    for (const url of ['http://example.com:3773', 'http://8.8.8.8:3773', 'http://169.254.169.254', 'http://studio.example.com:3773',
      CONNECT.replace('https', 'http'), 'http://192.168.1.20:3773/threads']) {
      for (const agreed of [undefined, true] as const) {
        expect(without(url, agreed), url).toBeInstanceOf(HostError);
        expect(without(url, agreed), url).not.toBeInstanceOf(Unencrypted);
      }
    }
    expect(without('https://studio.local:3773', true)).toEqual({ origin: 'https://studio.local:3773', kind: 'lan' });
    // Tailscale still has to carry its own.
    const overTailscale = target('http://studio.example.ts.net:3773', undefined, false, true);
    expect(overTailscale).toEqual({ origin: 'http://studio.example.ts.net:3773', kind: 'tailscale' });
    expect(socketOptions(overTailscale).createConnection).toBeTypeOf('function');
    // A name is looked up all the same. This one leads to no address of a home network.
    const { lookup } = socketOptions(target('http://studio.local:3773', undefined, false, true));
    await expect(new Promise((resolve, reject) => { lookup('localhost', {}, (error, ip) => (error ? reject(error) : resolve(ip))); }))
      .rejects.toThrow(/^That is not a T3 address/);
  });

  it('keeps the addresses T3 gave that can be used, once each, and none of a machine\'s own loopback', () => {
    const given = ['http://127.0.0.1:3773', CONNECT + '/pair#token=x', 'https://studio.example.ts.net/', 'http://192.168.1.20:3773',
      CONNECT, 'http://studio.example.ts.net:3773', 'http://169.254.169.254', 'nonsense', 'http://localhost:3773'];
    expect(usableTargets(given)).toEqual([
      { origin: CONNECT, kind: 't3_connect' }, { origin: 'https://studio.example.ts.net', kind: 'tailscale' },
      { origin: 'http://studio.example.ts.net:3773', kind: 'tailscale' },
    ]);
    expect(usableTargets(given, true).map((to) => to.origin)).toContain('http://192.168.1.20:3773');
  });

  it('reads T3\'s own pairing links, hosted and direct, with a T3 Connect address in them', () => {
    for (const page of ['https://app.t3.codes', 'https://nightly.app.t3.codes']) {
      expect(directTarget({ mode: 'direct', link: page + '/pair?host=' + encodeURIComponent(CONNECT) + '#token=ABCD2345WXYZ' }))
        .toEqual({ target: { origin: CONNECT, kind: 't3_connect' }, credential: 'ABCD2345WXYZ' });
    }
    expect(directTarget({ mode: 'direct', link: CONNECT + '/pair#token=ABCD2345WXYZ' }).target.origin).toBe(CONNECT);
    // Only T3's own page may name another machine.
    expect(() => directTarget({ mode: 'direct', link: 'https://app.t3.codes.example.net/pair?host=' + encodeURIComponent(CONNECT) + '#token=ABCD2345WXYZ' })).toThrow();
    for (const url of LOOK_ALIKES) {
      expect(() => directTarget({ mode: 'direct', link: 'https://app.t3.codes/pair?host=' + encodeURIComponent(url) + '#token=ABCD2345WXYZ' }), url).toThrow();
    }
  });
});

describe('What was pasted cannot be used', () => {
  const says = (input: { link?: string; url?: string; code?: string }) => {
    try { directTarget({ mode: 'direct', ...input }); } catch (error) { return (error as Error).message; }
    return 'It was taken.';
  };

  it.each(['ABCD2345WXYZ', 'studio', CONNECT, CONNECT + '/pair', CONNECT + '/pair#token=', CONNECT + '/pair#token=AB',
    CONNECT + '/pair#token=ABCD 2345', CONNECT + '/pair#token=ABCD2345WXYZ&token=ABCD2345WXYY', CONNECT + '/threads#token=ABCD2345WXYZ',
    't3code://pair', 't3code://pair?pairingUrl=nonsense', 'ftp://studio.example.ts.net/pair#token=ABCD2345WXYZ',
    CONNECT.replace('//', '//me:secret@') + '/pair#token=ABCD2345WXYZ'])('says that %s is no pairing link', (link) => {
    expect(says({ link })).toBe('That is not a T3 pairing link. In T3 on that machine, open Settings, Sharing & access, create a pairing link and paste all of it.');
  });

  it('says so of an address and of a code, and where to copy a good one', () => {
    const address = 'That is not a T3 address Dusk can use. Copy the address, or a new pairing link, from T3 on that machine.';
    expect(says({ link: 'https://example.com/pair#token=ABCD2345WXYZ' })).toBe(address);
    for (const url of ['studio', 'studio.example.ts.net:3773', 'https://example.com', CONNECT + '/threads']) {
      expect(says({ url, code: 'ABCD2345WXYZ' }), url).toBe(address);
    }
    expect(says({ url: CONNECT, code: 'ABC' })).toBe('That pairing code is not complete. Copy it again from T3 on that machine.');
    expect(says({ link: 'http://192.168.1.20:3773/pair#token=ABCD2345WXYZ' })).toMatch(/^Use an https, Tailscale or T3 Connect address\./);
    for (const more of [{}, { unencrypted: true as const }]) {
      expect(says({ link: 'http://192.168.1.20:3773/pair', ...more })).toMatch(/^That is not a T3 pairing link\./);
      expect(says({ url: 'http://192.168.1.20:3773', code: 'ABC', ...more })).toMatch(/^That pairing code is not complete\./);
    }
  });
});

describe('Tailscale on this device', () => {
  const nic = (address: string, more: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo =>
    ({ address, family: address.includes(':') ? 'IPv6' : 'IPv4', netmask: '', mac: '00:00:00:00:00:00', internal: false, cidr: null, scopeid: 0, ...more }) as NetworkInterfaceInfo;

  it('is read from its own network interface', () => {
    const at = (interfaces: Record<string, NetworkInterfaceInfo[]>) => [...tailscale.tailscaleAddresses(interfaces)];
    expect(at({ lo: [nic('127.0.0.1')], tailscale0: [nic('100.64.0.1'), nic('fd7a:115c:a1e0::1')] })).toEqual(['100.64.0.1', 'fd7a:115c:a1e0::1']);
    expect(at({ Tailscale: [nic('100.64.0.1')] })).toEqual(['100.64.0.1']);
    // Turned off, Linux and Windows keep it with an address of their own.
    expect(at({ tailscale0: [nic('fe80::5e2a:7f1c:93d4:b1', { scopeid: 5 })] })).toEqual([]);
    expect(at({ Tailscale: [nic('fe80::1c6d'), nic('169.254.83.107')] })).toEqual([]);
    // A Mac calls every tunnel `utunN`.
    expect(at({ utun3: [nic('100.64.0.1'), nic('fe80::9'), nic('fd7a:115c:a1e0::1')], utun4: [nic('10.8.0.2')], utun5: [nic('100.64.0.9')] }))
      .toEqual(['100.64.0.1', 'fd7a:115c:a1e0::1']);
    // Anyone on the local network can give a network card an address of that range.
    expect(at({ en0: [nic('100.64.0.1', { mac: '02:00:00:00:00:01' }), nic('fd7a:115c:a1e0::1', { mac: '02:00:00:00:00:01' })] })).toEqual([]);
    expect(at({ eth0: [nic('192.168.1.5', { mac: '02:00:00:00:00:01' })] })).toEqual([]);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('must carry a plain http connection to a Tailscale address, or not one byte is sent', async () => {
    let received = '';
    const sockets = new Set<{ destroy(): void }>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('data', (bytes) => {
        received += bytes.toString();
        socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}');
      });
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // Stands for another computer on the local network that holds the machine's Tailscale address.
    const to: Target = { origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, kind: 'tailscale' };
    const addresses = vi.spyOn(tailscale, 'tailscaleAddresses').mockReturnValue(new Set());
    try {
      await expect(exchange(to, 'secret-code', AbortSignal.timeout(3000))).rejects.toThrow(TAILSCALE_OFF);
      addresses.mockReturnValue(new Set(['100.64.0.1']));
      await expect(exchange(to, 'secret-code', AbortSignal.timeout(3000))).rejects.toThrow(TAILSCALE_OFF);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(received).toBe('');
      // The connection leaves through Tailscale's own interface.
      addresses.mockReturnValue(new Set(['127.0.0.1']));
      await expect(exchange(to, 'secret-code', AbortSignal.timeout(3000))).rejects.toThrow(/^That pairing code is wrong, already used or too old\./);
      expect(received).toContain('secret-code');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
