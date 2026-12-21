import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AddEnvironmentModal } from '@/components/environments/AddEnvironmentModal';
import { EnvironmentsMapView } from '@/components/environments/EnvironmentsMapView';
import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { FluidProvider } from '@/lib/fluid-provider';
import type { MachineList, Machine, Source } from '@/lib/environments-api';

const route = {
  health: 'healthy', mode: 'rpc', successes: 3, latencyMs: 12, checkedAt: null, lastSuccessAt: null,
} as const;
const host: Machine = {
  id: 'workstation-alpha', name: 'Studio', enabled: true, status: 'online', kind: 'desktop',
  activeRoute: 'tailscale', preferredRoute: 'lan', localFallback: false, linkOut: 'app', addedAt: '',
  t3Version: null, switchedAt: 0, lastSyncedAt: null, suggestedRoutes: [], routes: [
    { ...route, kind: 'lan', origin: 'http://workstation.local:3773', health: 'offline', latencyMs: null },
    { ...route, kind: 'tailscale', origin: 'https://dev-laptop.example.ts.net' },
  ],
};
const initialData: MachineList = {
  environments: [host], connectAvailable: true, links: [
    { environmentId: host.id, route: 'lan', active: false, health: 'offline' },
    { environmentId: host.id, route: 'tailscale', active: true, health: 'healthy' },
  ],
  summary: { total: 1, online: 1, links: 2, degraded: 0, disabled: 0 },
};
const render = (child: React.ReactNode) => renderToStaticMarkup(<FluidProvider>{child}</FluidProvider>);

describe('Connections', () => {
  it('shows the actual links in the map, highlights only active routes and names the machine controls', () => {
    const html = render(<EnvironmentsMapView initialData={initialData} />);
    for (const label of ['This app', 'This device', 'LAN', 'Tailscale', 'T3 Connect', 'Studio', 'Find a machine',
      'Map', 'List', 'Update all', 'Add environment', 'Link several', 'Enable Studio', 'Add a route to Studio']) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/env-route" data-active="true"[^>]*>.*?Tailscale/);
    expect(html).toContain('2 links');
    expect(html).not.toContain('Preferred route');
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
      summary: { online: 0, total: 0, disabled: 0, degraded: 0, links: 0 } }} />);
    expect(html).toContain('No machines linked');
    expect(html).not.toContain('Studio');
  });

  const props = { onClose() {}, onLinked() {}, connectAvailable: true };
  it('separates discovery from consent and requires a configured account for sign-in', () => {
    const local = render(<AddEnvironmentModal {...props} />);
    expect(local).toContain('Auto-detect');
    expect(local).not.toContain('type="submit"');
    expect(render(<AddEnvironmentModal {...props} initialTab={1} />)).toContain('Sign in with T3 Connect');
    expect(render(<AddEnvironmentModal {...props} initialTab={1} connectAvailable={false} />)).toContain('Use direct pairing');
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
