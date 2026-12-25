import { describe, expect, it } from 'vitest';
import type { EnvironmentView, LinkedEnvironment, MachineConnection } from '@dusk/shared/types';
import { parseTailnetPeers } from '../adapters/tailscale.js';
import { readPairClient } from '../t3-host/pair-client.js';
import { buildSetupMap, scanTailnet, tailnetOrigins } from '../t3-host/setup-map.js';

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

  it('asks https first, then T3\'s own port by name, and a bare address only when insecure LAN is allowed', () => {
    const peer = { dnsName: 'build.example.ts.net', ip: '100.64.0.2', hostName: 'build' };
    const named = ['https://build.example.ts.net', 'https://build.example.ts.net:3773', 'http://build.example.ts.net:3773'];
    expect(tailnetOrigins(peer)).toEqual(named);
    expect(tailnetOrigins(peer, true)).toEqual([...named, 'http://100.64.0.2:3773']);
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
  const state = (over: Partial<MachineConnection> = {}): MachineConnection => ({ state: 'ready', route: null, reason: null, fix: 'press', ...over });
  const online = state({ state: 'connected', route: 'tailscale', fix: null });
  const elsewhere = state({ reason: 'Pair it with a link.', fix: 'link' });
  const machine = (over: Partial<EnvironmentView>): EnvironmentView => ({
    id: 'x', name: 'X', kind: 'server', enabled: true, localFallback: false, linkOut: 'app', preferredRoute: null,
    activeRoute: 'tailscale', addedAt: '2026-01-01T00:00:00.000Z', t3Version: null, switchedAt: 0, routes: [],
    status: 'online', connection: online, lastSyncedAt: null, linkedEnvironments: [], thisDevice: false, ...over,
  });
  const link = (environmentId: string, over: Partial<LinkedEnvironment> = {}): LinkedEnvironment =>
    ({ environmentId, label: environmentId, status: 'reachable', routeHints: [], connection: state(), ...over });
  const none = { here: { environmentId: 'here', label: 'laptop', connection: state() }, machines: [], linkOrder: [], links: [], pressed: [],
    found: [], elsewhere, scannedAt: null, looking: false, tailscale: false, t3: 'ready' as const };

  it('lists this device, then its links in T3\'s order whether connected or not, then the rest, each once', () => {
    const map = buildSetupMap({ ...none,
      machines: [
        machine({ id: 'far-hub', name: 'Hub', linkedEnvironments: [link('far', { connection: elsewhere }), link('lab', { connection: elsewhere })] }),
        machine({ id: 'here', name: 'Laptop', thisDevice: true, linkedEnvironments: [link('lab')] }),
        machine({ id: 'studio', name: 'Studio', connection: state({ state: 'asleep', reason: 'Asleep.' }), routes: [{ kind: 'tailscale',
          origin: 'https://studio.example.ts.net', health: 'offline', latencyMs: null, checkedAt: null, lastSuccessAt: null, successes: 0, mode: 'rpc' }] }),
      ],
      linkOrder: ['lab', 'studio'], links: [link('lab', { routeHints: [{ kind: 't3_connect', origin: 'https://prod-0a1b.t3coderelay.com' }] })],
      pressed: [{ environmentId: 'gone', label: 'Gone', connection: state({ state: 'refused', reason: 'No longer linked.', fix: null }) }],
      found: [
        { environmentId: 'lab', label: 'Lab', origin: 'https://lab.example.ts.net', kind: 'tailscale' },
        { environmentId: 'new', label: 'New', origin: 'https://new.example.ts.net', kind: 'tailscale' },
      ],
    });
    expect(map.machines.map((m) => [m.environmentId, m.source, m.paired, m.connection.state, m.connection.fix, m.via ?? null])).toEqual([
      ['here', 'this_device', true, 'connected', null, null],
      ['lab', 'linked', false, 'ready', 'press', null],
      ['studio', 'paired', true, 'asleep', 'press', null],
      ['gone', 'linked', false, 'refused', null, null],
      ['far-hub', 'paired', true, 'connected', null, null],
      ['far', 'linked', false, 'ready', 'link', 'Hub'],
      ['new', 'tailnet', false, 'ready', 'link', null],
    ]);
    // The scan found another address of a machine that T3 links to. A press uses those of T3 alone, so its row names no other.
    expect(map.machines[1].routes).toEqual([{ kind: 't3_connect', origin: 'https://prod-0a1b.t3coderelay.com' }]);
  });

  it('shows this device before it is in Connections, with what a press on it would meet and how far T3 is set up here', () => {
    const connection = state({ state: 'asleep', reason: 'T3 is not running here.' });
    expect(buildSetupMap({ ...none, here: { ...none.here, connection }, looking: true, t3: 'not_opened' })).toEqual({
      machines: [{ environmentId: 'here', label: 'laptop', source: 'this_device', paired: false, connection, routes: [{ kind: 'local', origin: null }] }],
      scannedAt: null, looking: true, tailscale: false, t3: 'not_opened',
    });
  });

  it('includes disconnected and opening flags on this device only while unpaired and true', () => {
    const connection = state({ state: 'asleep', reason: 'T3 is not running here.' });
    expect(buildSetupMap({ ...none, here: { ...none.here, connection, disconnected: true, opening: true } }).machines[0])
      .toMatchObject({ environmentId: 'here', paired: false, disconnected: true, opening: true });
    const paired = buildSetupMap({
      ...none,
      here: { ...none.here, connection, disconnected: true, opening: true },
      machines: [machine({ id: 'here', name: 'Laptop', thisDevice: true })],
    }).machines[0];
    expect(paired.paired).toBe(true);
    expect('disconnected' in paired).toBe(false);
    expect('opening' in paired).toBe(false);
  });
});

describe('T3\'s answer to pairClient', () => {
  const value = { type: 'credential', environmentId: 'a', label: 'A', urls: ['https://a.example.ts.net'], credential: 'abcdef123', expiresAt: 'x' };
  const refused = (reason: string) => ({ failure: [{ _tag: 'Fail', error: { _tag: 'PeerLinkError', reason, message: 'A message with an address in it' } }] });

  it('reads a code and the machine\'s addresses, for the machine it was asked about alone', () => {
    expect(readPairClient({ value }, 'a')).toEqual({ credential: 'abcdef123', urls: ['https://a.example.ts.net'] });
    expect(() => readPairClient({ value }, 'b')).toThrow(expect.objectContaining({ refusal: 'failed' }));
  });

  it('keeps T3\'s reason, and none of its message', () => {
    for (const reason of ['unreachable', 'link_access', 'version', 'refused']) {
      expect(() => readPairClient({ value: { type: 'unsupported', environmentId: 'a', reason } }, 'a')).toThrow(expect.objectContaining({ refusal: reason }));
    }
    for (const reason of ['unknown_link', 'expired', 'disabled']) {
      expect(() => readPairClient(refused(reason), 'a')).toThrow(expect.objectContaining({ refusal: reason, message: 'T3 could not pair that machine.' }));
    }
    // T3 before 0.1.12 lists the machines it links to and does not know this question.
    expect(() => readPairClient({ failure: [{ _tag: 'Die', defect: 'Unknown request tag: peerLinks.pairClient' }] }, 'a'))
      .toThrow(expect.objectContaining({ refusal: 'old_here' }));
    for (const odd of [refused('something_new'), { failure: [{ _tag: 'Die', defect: 'Out of memory' }] }, { failure: 'text' }, { failure: undefined }, { value: 42 }, { value: { type: 'credential' } }]) {
      expect(() => readPairClient(odd, 'a')).toThrow(expect.objectContaining({ refusal: 'failed' }));
    }
  });
});
