import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AddEnvironmentModal, expectedMachine } from '@/components/environments/AddEnvironmentModal';
import { EnvironmentsMapView } from '@/components/environments/EnvironmentsMapView';
import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { FluidProvider } from '@/lib/fluid-provider';
import { discoveredMachines, listMatches, type MachineList, type Machine, type Source } from '@/lib/environments-api';

const route = {
  health: 'healthy', mode: 'rpc', successes: 3, latencyMs: 12, checkedAt: null, lastSuccessAt: null,
} as const;
const host: Machine = {
  id: 'workstation-alpha', name: 'Studio', enabled: true, status: 'online', kind: 'desktop',
  activeRoute: 'tailscale', preferredRoute: 'lan', localFallback: false, linkOut: 'app', addedAt: '',
  t3Version: null, switchedAt: 0, lastSyncedAt: null, suggestedRoutes: [], linkedEnvironments: [], routes: [
    { ...route, kind: 'lan', origin: 'http://workstation.local:3773', health: 'offline', latencyMs: null },
    { ...route, kind: 'tailscale', origin: 'https://dev-laptop.example.ts.net' },
  ],
};
const initialData: MachineList = {
  environments: [host], connectAvailable: true, links: [
    { environmentId: host.id, route: 'lan', active: false, health: 'offline' },
    { environmentId: host.id, route: 'tailscale', active: true, health: 'healthy' },
  ],
  summary: { total: 1, online: 1, links: 2, degraded: 0, disabled: 0, discovered: 0 },
};
const linked = {
  environmentId: 'build-box', label: 'Build box', status: 'reachable' as const,
  routeHints: [{ kind: 'tailscale' as const, origin: 'https://build-box.example.ts.net' }],
};
const withLinks: MachineList = {
  ...initialData,
  environments: [{ ...host, linkedEnvironments: [linked] }],
  summary: { ...initialData.summary, discovered: 1 },
};
const render = (child: React.ReactNode) => renderToStaticMarkup(<FluidProvider>{child}</FluidProvider>);

describe('Connections', () => {
  it('keeps the report of a linked machine that says how to reach it when several machines report it', () => {
    const bare = { ...linked, status: 'unknown' as const, routeHints: [] };
    const first: Machine = { ...host, linkedEnvironments: [bare] };
    const second: Machine = { ...host, id: 'home-lab', name: 'Home lab', linkedEnvironments: [linked] };
    expect(discoveredMachines([first, second])).toEqual([{ link: linked, via: second }]);
    // An equal report keeps the first one listed.
    expect(discoveredMachines([second, { ...first, linkedEnvironments: [linked] }])).toEqual([{ link: linked, via: second }]);
    // A paired machine is never offered again.
    expect(discoveredMachines([first, { ...second, id: linked.environmentId }])).toEqual([]);
  });

  it('finds a machine linked in T3 in the list, under the machine that links to it', () => {
    const other = { ...linked, environmentId: 'render-box', label: 'Render box', routeHints: [] };
    const machines = [{ ...host, linkedEnvironments: [linked, other] }];
    expect(listMatches(machines, '')).toEqual(machines);
    expect(listMatches(machines, 'studio')).toEqual(machines);
    expect(listMatches(machines, ' BUILD ')).toEqual([{ ...host, linkedEnvironments: [linked] }]);
    expect(listMatches(machines, 'nothing')).toEqual([]);
  });

  it('pairs this device with its own ID, and a linked machine only on the tabs that reach it', () => {
    const discovered = { link: linked, via: host };
    expect(expectedMachine(0, undefined, discovered)).toBeUndefined();
    expect(expectedMachine(1, undefined, discovered)).toBe('build-box');
    expect(expectedMachine(2, undefined, discovered)).toBe('build-box');
    expect(expectedMachine(1, host)).toBe(host.id);
    expect(expectedMachine(1)).toBeUndefined();
  });

  it('shows the actual links in the map, highlights only active routes and names the machine controls', () => {
    const html = render(<EnvironmentsMapView initialData={initialData} />);
    for (const label of ['This app', 'This device', 'LAN', 'Tailscale', 'T3 Connect', 'Studio', 'Find a machine',
      'Map', 'List', 'Update all', 'Add environment', 'Link several', 'Enable Studio', 'Add a route to Studio']) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/env-route" data-active="true"[^>]*>.*?Tailscale/);
    expect(html).toContain('2 links');
    expect(html).not.toContain('Preferred route');
    // A machine with no links in T3 shows nothing extra.
    expect(html).not.toContain('Linked in T3');
    expect(html).not.toContain('data-linked');
  });

  it('shows machines a paired machine links to in T3, in the map and under that machine in the list, each with Pair', () => {
    const map = render(<EnvironmentsMapView initialData={withLinks} />);
    expect(map).toContain('1 more linked in T3');
    expect(map).toContain('class="env-machine" data-linked="true"');
    expect(map).toContain('Build box');
    expect(map).toContain('Reachable · via Studio');
    expect(map).toContain('aria-label="Pair Build box"');
    const list = render(<EnvironmentsMapView initialMode="list" initialData={withLinks} />);
    expect(list).toContain('aria-label="Linked in T3 from Studio"');
    expect(list).toContain('Reachable · Tailscale');
    expect(list).toContain('aria-label="Pair Build box"');
    // The address the linked machine was reported at is a hint, never a pairing secret.
    expect(list).not.toContain('build-box.example.ts.net');
  });

  it('shows latency, failover and controls for the same machine in list view', () => {
    const html = render(<EnvironmentsMapView initialMode="list" initialData={initialData} />);
    expect(html).toContain('Using Tailscale until LAN is stable.');
    expect(html).toContain('12 ms');
    expect(html).toContain('Preferred route');
    expect(html).toContain('Automatic');
    expect(html).toContain('Test reply access');
    expect(html).toContain('Disconnect');
    expect(html).not.toContain('data-environments-map');
  });

  it('offers a first connection without rendering sample machines', () => {
    const html = render(<EnvironmentsMapView initialData={{ ...initialData, environments: [],
      summary: { online: 0, total: 0, disabled: 0, degraded: 0, links: 0, discovered: 0 } }} />);
    expect(html).toContain('No machines linked');
    expect(html).not.toContain('Studio');
  });

  const props = { onClose() {}, onLinked() {}, connectAvailable: true };
  it('separates discovery from consent and requires a configured account for sign-in', () => {
    const local = render(<AddEnvironmentModal {...props} />);
    expect(local).toContain('Auto-detect');
    expect(local).not.toContain('type="submit"');
    expect(render(<AddEnvironmentModal {...props} initialTab={1} />)).toContain('Sign in with T3 Connect');
    const off = render(<AddEnvironmentModal {...props} initialTab={1} connectAvailable={false} />);
    expect(off).toContain('Use direct pairing');
    expect(off).toContain('T3 Connect sign-in is off on this server.');
    expect(off).not.toContain('Sign in with T3 Connect');
  });
  it('masks direct credentials, supports per-machine route suggestions and multiple links', () => {
    const link = render(<AddEnvironmentModal {...props} initialTab={2} />);
    expect(link).toContain('type="password"');
    expect(link).toContain('Use a code instead');
    const pair = render(<AddEnvironmentModal {...props} machine={host} suggestion={{ kind: 'lan', origin: 'http://workstation.local:3773' }} />);
    expect(pair).toContain('Add a link to Studio');
    expect(pair).toContain('Server address');
    expect(pair).toContain('Pairing code');
    expect(pair).toContain('type="password"');
    expect(render(<AddEnvironmentModal {...props} several />)).toContain('one T3 pairing link per line');
    // The example address is https, the scheme a machine across the network should use.
    const code = render(<AddEnvironmentModal {...props} machine={host} suggestion={{ kind: 'lan', origin: 'https://studio.example.ts.net' }} />);
    expect(code).toContain('placeholder="https://workstation.example.ts.net"');
    expect(code).not.toContain('placeholder="http://');
  });
  it('opens a machine linked in T3 on direct pairing, with its name and reported address filled in', () => {
    const html = render(<AddEnvironmentModal {...props} discovered={{ link: linked, via: host }} />);
    expect(html).toContain('Pair Build box');
    expect(html).toContain('Studio links to Build box in T3.');
    expect(html).toContain('value="https://build-box.example.ts.net"');
    expect(html).toMatch(/<option value="tailscale" selected="">/);
    expect(html).toContain('value="Build box"');
    expect(html).toContain('Pairing code');
    expect(html).toContain('type="password"');
  });
  it('keeps stale and user-only requests out of the reply flow', () => {
    const detail = (overrides: Partial<Source>) => render(<EnvironmentCard onBack={() => {}} card={{
      id: 'card-1', metadata: { environment: { environmentName: 'Studio', linkOut: 'web', ...overrides } },
      threadLink: 't3-thread://v2/workstation-alpha/shared', title: 'Review', body: 'Choose a colour',
    }} />);
    expect(detail({})).toContain('Review reply');
    expect(detail({})).toContain('https://app.t3.codes/threads/workstation-alpha/shared');
    expect(detail({ stale: true })).toContain('Out of date');
    expect(detail({ stale: true })).not.toContain('<textarea');
    expect(detail({ request: true })).not.toContain('<textarea');
    expect(detail({ signIn: true })).toContain('Manage connections');
  });
});
