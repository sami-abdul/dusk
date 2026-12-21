import { describe, expect, it } from 'vitest';
import type { EnvironmentView } from '@dusk/shared/types';
import { parseTailnetPeers } from '../adapters/tailscale.js';
import { buildSetupMap, pairingOrigins, readPairClient, routeKindOf, scanTailnet, tailnetOrigins } from '../t3-host/setup-map.js';

describe('Route kinds read from an address', () => {
  it('names Tailscale, LAN, T3 Connect and this device', () => {
    expect(routeKindOf('https://box.example.ts.net')).toBe('tailscale');
    expect(routeKindOf('http://100.101.2.3:3773')).toBe('tailscale');
    expect(routeKindOf('http://192.168.1.20:3773')).toBe('lan');
    expect(routeKindOf('https://box.local:3773')).toBe('lan');
    expect(routeKindOf('https://relay.t3.codes')).toBe('t3_connect');
    expect(routeKindOf('http://127.0.0.1:3773')).toBe('local');
    expect(routeKindOf('https://example.com')).toBeNull();
    expect(routeKindOf('not a url')).toBeNull();
  });

  it('tries Tailscale and LAN before T3 Connect, and never the linked machine\'s loopback', () => {
    expect(pairingOrigins(['https://relay.t3.codes/x', 'http://127.0.0.1:3773', 'https://box.local:3773', 'https://box.example.ts.net/pair']))
      .toEqual(['https://box.example.ts.net', 'https://box.local:3773', 'https://relay.t3.codes']);
    // Plain http is tried only when insecure LAN is allowed, since pairing refuses it otherwise.
    expect(pairingOrigins(['http://192.168.1.20:3773', 'https://box.example.ts.net'])).toEqual(['https://box.example.ts.net']);
    expect(pairingOrigins(['http://192.168.1.20:3773', 'https://box.example.ts.net'], true))
      .toEqual(['https://box.example.ts.net', 'http://192.168.1.20:3773']);
  });
});

describe('Tailnet scan', () => {
  const status = {
    Self: { HostName: 'me' },
    Peer: {
      a: { HostName: 'build', DNSName: 'build.example.ts.net.', TailscaleIPs: ['100.64.0.2', 'fd7a::2'], Online: true },
      b: { HostName: 'phone', DNSName: 'phone.example.ts.net.', TailscaleIPs: ['100.64.0.3'], Online: false },
      c: { HostName: 'odd', DNSName: 'bad name', TailscaleIPs: ['100.64.0.4'], Online: true },
      d: { HostName: 'lab', DNSName: 'lab.example.ts.net.', TailscaleIPs: ['100.64.0.5'], Online: true },
      e: { HostName: 'se-sto-wg-001', DNSName: 'se-sto-wg-001.mullvad.ts.net.', TailscaleIPs: ['100.64.0.6'], Online: true },
    },
  };

  it('reads only online peers from tailscale status', () => {
    expect(parseTailnetPeers(status)).toEqual([
      { dnsName: 'build.example.ts.net', ip: '100.64.0.2', hostName: 'build' },
      { dnsName: null, ip: '100.64.0.4', hostName: 'odd' },
      { dnsName: 'lab.example.ts.net', ip: '100.64.0.5', hostName: 'lab' },
    ]);
    expect(parseTailnetPeers('nonsense')).toEqual([]);
    expect(parseTailnetPeers({ Peer: null })).toEqual([]);
  });

  it('asks https first, and plain http only when insecure LAN is allowed', () => {
    const peer = { dnsName: 'build.example.ts.net', ip: '100.64.0.2', hostName: 'build' };
    expect(tailnetOrigins(peer)).toEqual(['https://build.example.ts.net', 'https://build.example.ts.net:3773']);
    expect(tailnetOrigins(peer, true)).toContain('http://100.64.0.2:3773');
  });

  it('keeps each T3 that answers once, at its first address that answers', async () => {
    const asked: string[] = [];
    const found = await scanTailnet(parseTailnetPeers(status), AbortSignal.timeout(5000), {
      probe: async (to) => {
        asked.push(to.origin);
        if (to.origin === 'https://build.example.ts.net:3773') return { environmentId: 'env-build', label: 'Build server' };
        if (to.origin === 'https://lab.example.ts.net') return { environmentId: 'env-lab', label: '' };
        throw new Error('no T3');
      },
    });
    expect(found).toEqual([
      { environmentId: 'env-build', label: 'Build server', origin: 'https://build.example.ts.net:3773', kind: 'tailscale' },
      { environmentId: 'env-lab', label: 'lab', origin: 'https://lab.example.ts.net', kind: 'tailscale' },
    ]);
    expect(asked).not.toContain('https://lab.example.ts.net:3773');
  });
});

describe('The map', () => {
  const machine = (over: Partial<EnvironmentView>): EnvironmentView => ({
    id: 'x', name: 'X', kind: 'server', enabled: true, localFallback: false, linkOut: 'app', preferredRoute: null,
    activeRoute: 'tailscale', addedAt: '2026-01-01T00:00:00.000Z', t3Version: null, switchedAt: 0, routes: [],
    status: 'online', suggestedRoutes: [], lastSyncedAt: null, linkedEnvironments: [], thisDevice: false, ...over,
  });

  it('lists each machine once, paired before linked before found, and marks what T3 can pair', () => {
    const map = buildSetupMap({
      thisDeviceId: 'here', thisDeviceName: 'laptop', scannedAt: null,
      machines: [
        machine({ id: 'here', name: 'Laptop', thisDevice: true, linkedEnvironments: [
          { environmentId: 'lab', label: 'Lab', status: 'unknown', routeHints: [] },
          { environmentId: 'srv', label: 'Server again', status: 'reachable', routeHints: [] },
        ] }),
        machine({ id: 'srv', name: 'Server', status: 'degraded', routes: [{ kind: 'tailscale', origin: 'https://srv.example.ts.net',
          health: 'offline', latencyMs: null, checkedAt: null, lastSuccessAt: null, successes: 0, mode: 'rpc' }],
        linkedEnvironments: [{ environmentId: 'far', label: 'Far', status: 'unreachable', routeHints: [{ kind: 'lan', origin: 'https://far.local' }] }] }),
      ],
      found: [
        { environmentId: 'lab', label: 'Lab', origin: 'https://lab.example.ts.net', kind: 'tailscale' },
        { environmentId: 'new', label: 'New', origin: 'https://new.example.ts.net', kind: 'tailscale' },
      ],
    });
    expect(map.machines.map((m) => [m.environmentId, m.source, m.paired, m.online, m.pairThroughT3 ?? false, m.via ?? null])).toEqual([
      ['here', 'this_device', true, true, false, null],
      ['srv', 'paired', true, false, false, null],
      ['lab', 'linked', false, true, true, null],
      ['far', 'linked', false, false, false, 'Server'],
      ['new', 'tailnet', false, true, false, null],
    ]);
    expect(map.machines[2].routes).toEqual([{ kind: 'tailscale', origin: 'https://lab.example.ts.net' }]);
  });

  it('offers Pair through T3 for a machine this device links to, even when a paired machine listed first links to it too', () => {
    const map = buildSetupMap({
      thisDeviceId: 'here', thisDeviceName: 'laptop', scannedAt: null,
      machines: [
        machine({ id: 'srv', name: 'Server', linkedEnvironments: [{ environmentId: 'lab', label: 'Lab', status: 'reachable', routeHints: [] }] }),
        machine({ id: 'here', name: 'Laptop', thisDevice: true, linkedEnvironments: [{ environmentId: 'lab', label: 'Lab', status: 'reachable', routeHints: [] }] }),
      ],
      found: [],
    });
    expect(map.machines.find((m) => m.environmentId === 'lab')).toMatchObject({ pairThroughT3: true });
    expect(map.machines.find((m) => m.environmentId === 'lab')?.via).toBeUndefined();
  });

  it('shows this device unpaired when it is not in Connections yet', () => {
    expect(buildSetupMap({ thisDeviceId: 'here', thisDeviceName: 'laptop', scannedAt: null, machines: [], found: [] }).machines)
      .toEqual([{ environmentId: 'here', label: 'laptop', source: 'this_device', paired: false, online: null, routes: [{ kind: 'local', origin: null }] }]);
  });
});

describe('T3\'s answer to pairClient', () => {
  it('reads a credential and refuses anything else in plain words', () => {
    expect(readPairClient({ type: 'credential', environmentId: 'a', label: 'A', urls: ['https://a.example.ts.net'], credential: 'abcdef123', expiresAt: 'x' }, 'a'))
      .toEqual({ credential: 'abcdef123', urls: ['https://a.example.ts.net'] });
    expect(() => readPairClient({ type: 'credential', environmentId: 'b', urls: [], credential: 'abcdef123' }, 'a')).toThrow('Check the selected machine.');
    expect(() => readPairClient({ type: 'unsupported', reason: 'unreachable' }, 'a')).toThrow(/^T3 cannot reach that machine right now\./);
    expect(() => readPairClient({ refused: true }, 'a')).toThrow(/^T3 could not pair that machine\./);
    expect(() => readPairClient(42, 'a')).toThrow(/does not understand/);
  });
});
