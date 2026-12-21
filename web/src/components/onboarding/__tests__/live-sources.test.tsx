import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentList, EnvironmentView, T3McpBridge, T3McpReuseEntry } from '@dusk/shared';
import {
  directPairRequest,
  LIST_RECHECK_MS,
  runConnectSignIn,
  selectionPatches,
  SIGN_IN_TIMEOUT_MS,
  toLocalMachine,
  toOnboardingEnvironments,
  toT3McpSummaries,
  useOnboardingSources,
  type ConnectSignInApi,
  type OnboardingSources,
} from '../live-sources';
import type { OnboardingMode } from '../onboarding-types';
import { call, json, mount, settle, stubWindow, unmountAll } from './harness';

const route = (kind: EnvironmentView['routes'][number]['kind']): EnvironmentView['routes'][number] => ({
  kind, origin: kind === 'local' ? null : 'http://192.168.1.20:3773', health: 'healthy', latencyMs: 3, checkedAt: null,
  lastSuccessAt: null, successes: 3, mode: 'rpc',
});

const machine = (patch: Partial<EnvironmentView> = {}): EnvironmentView => ({
  id: 'env-build', name: 'Build server', kind: 'server', enabled: true, localFallback: false, linkOut: 'app',
  preferredRoute: null, activeRoute: 'tailscale', addedAt: '2026-12-20T00:00:00.000Z', t3Version: null, switchedAt: 0,
  routes: [route('lan'), route('tailscale')], status: 'online', suggestedRoutes: [], lastSyncedAt: null,
  linkedEnvironments: [], thisDevice: false, ...patch,
});

const list = (environments: EnvironmentView[], connectAvailable = true): EnvironmentList => ({
  environments, links: [], connectAvailable, profile: { state: 'bound', boundEnvironmentId: 'dev-laptop', message: null },
  summary: { total: environments.length, links: 0, online: 0, degraded: 0, disabled: 0, discovered: 0 },
});

const t3Server = (patch: Partial<T3McpReuseEntry> = {}): T3McpReuseEntry => ({
  name: 'linear', transport: 'sse', endpointSummary: 'https://mcp.example/sse', capabilities: ['issues', 'cycles'],
  status: 'available', source: 't3_api', connectorKey: 't3:linear', enabled: false,
  routing: { mode: 'all', workspaceIds: [], updatedAt: null }, updatedAt: null, ...patch,
});

describe('machines for the map', () => {
  it('leaves out this device, keeps each route and shows status in words', () => {
    const local = machine({ id: 'env-here', name: 'This laptop', routes: [route('local')], activeRoute: 'local', thisDevice: true });
    const offline = machine({ id: 'env-lab', name: 'Home lab', status: 'degraded', activeRoute: null, preferredRoute: 'lan' });
    const off = machine({ id: 'env-off', name: 'Old box', enabled: false, status: 'disabled' });
    const unrouted = machine({ id: 'env-none', routes: [], activeRoute: null });
    expect(toOnboardingEnvironments(list([local, machine(), offline, off, unrouted]))).toEqual([
      { id: 'env-build', label: 'Build server', detail: 'Online', routes: ['lan', 'tailscale'], activeRoute: 'tailscale', online: true },
      { id: 'env-lab', label: 'Home lab', detail: 'Offline', routes: ['lan', 'tailscale'], activeRoute: 'lan', online: false },
      { id: 'env-off', label: 'Old box', detail: 'Off', routes: ['lan', 'tailscale'], activeRoute: 'tailscale', online: false },
    ]);
  });

  it('lists another T3 reached on this device like any machine, since only the server\'s mark makes this device', () => {
    const other = machine({ id: 'env-other-profile', name: 'Other profile', routes: [route('local')], activeRoute: 'local' });
    expect(toOnboardingEnvironments(list([other]))).toEqual([
      { id: 'env-other-profile', label: 'Other profile', detail: 'Online', routes: ['local'], activeRoute: 'local', online: true },
    ]);
  });

  it('finds this device by the server\'s mark, not by a local route, and reports nothing until it is paired', () => {
    const other = machine({ id: 'env-other-profile', name: 'Other profile', routes: [route('local')], activeRoute: 'local' });
    const local = machine({
      id: 'env-here', name: 'This laptop', routes: [route('local')], activeRoute: 'local', status: 'compatibility', thisDevice: true,
    });
    expect(toLocalMachine(list([machine(), other, local]))).toEqual({ name: 'This laptop', status: 'compatibility' });
    // A T3 on this device that the server does not read is not this device.
    expect(toLocalMachine(list([machine(), other]))).toBeNull();
    expect(toLocalMachine(list([machine()]))).toBeNull();
  });

  it('turns a left-out machine off and makes a picked route preferred, and patches nothing else', () => {
    const machines = toOnboardingEnvironments(list([machine(), machine({ id: 'env-lab', name: 'Home lab' })]));
    const selection = { routes: { 'env-build': 'lan' as const, 'env-lab': 'tailscale' as const, 'sample-build': 'lan' as const },
      excluded: ['env-lab', 'sample-lab'] };
    expect(selectionPatches(selection, machines)).toEqual([
      { id: 'env-build', patch: { preferredRoute: 'lan' } },
      { id: 'env-lab', patch: { enabled: false } },
    ]);
    expect(selectionPatches({ routes: {}, excluded: [] }, machines)).toEqual([]);
  });
});

describe('T3 servers for the tools screen', () => {
  it('offers what T3 has, says what each does, and offers nothing when T3 is away', () => {
    const bridge: T3McpBridge = {
      available: true,
      servers: [t3Server(), t3Server({ name: '@team/docs', capabilities: [], enabled: true }),
        t3Server({ name: 'broken', status: 'unavailable' })],
    };
    expect(toT3McpSummaries(bridge)).toEqual([
      { id: 'linear', label: 'linear', detail: 'issues, cycles' },
      { id: '@team/docs', label: '@team/docs', detail: 'Already reused' },
    ]);
    expect(toT3McpSummaries({ ...bridge, available: false })).toEqual([]);
  });
});

describe('pairing requests', () => {
  it('sends a link as it is, and a code with its address', () => {
    expect(directPairRequest({ kind: 'link', value: 'https://t3.example/pair#token=abcdef123' }))
      .toEqual({ mode: 'direct', link: 'https://t3.example/pair#token=abcdef123' });
    expect(directPairRequest({ kind: 'code', value: 'K7Q2-9XPA', url: 'http://192.168.1.20:3773' }))
      .toEqual({ mode: 'direct', url: 'http://192.168.1.20:3773', code: 'K7Q2-9XPA' });
  });
});

describe('T3 Connect sign-in', () => {
  const flow = { flowId: '7f1c6a52-3c1e-4d0b-9a57-0c1f8e5b2d11', userCode: 'WDJB-MJHT', verificationUrl: 'https://connect.example', retryMs: 1 };
  const fakeApi = (polls: Awaited<ReturnType<ConnectSignInApi['poll']>>[]) => ({
    start: vi.fn(async () => flow),
    poll: vi.fn(async () => polls.shift() ?? {}),
    pair: vi.fn(async () => ({})),
  });

  it('shows the code, waits, then pairs the first machine this app does not have', async () => {
    const api = fakeApi([{ retryMs: 1 }, { machines: [{ environmentId: 'env-here', label: 'Laptop' }, { environmentId: 'env-build', label: 'Build server' }] }]);
    const onPrompt = vi.fn();
    const result = await runConnectSignIn(api, new Set(['env-here']), { onPrompt, signal: new AbortController().signal });
    expect(onPrompt).toHaveBeenCalledWith({ userCode: 'WDJB-MJHT', verificationUrl: 'https://connect.example' });
    expect(api.poll).toHaveBeenCalledTimes(2);
    expect(api.pair).toHaveBeenCalledWith({ mode: 'connect', flowId: flow.flowId, environmentId: 'env-build' });
    expect(result).toBe('Paired Build server.');
  });

  it('pairs nothing when every machine is already linked', async () => {
    const api = fakeApi([{ machines: [{ environmentId: 'env-here', label: 'Laptop' }] }]);
    const result = await runConnectSignIn(api, new Set(['env-here']), { onPrompt: vi.fn(), signal: new AbortController().signal });
    expect(api.pair).not.toHaveBeenCalled();
    expect(result).toMatch(/already linked/);
  });

  it('stops when cancelled and gives up after the time limit', async () => {
    const cancelled = new AbortController();
    const api = fakeApi([]);
    const waiting = runConnectSignIn(api, new Set(), { onPrompt: () => cancelled.abort(), signal: cancelled.signal });
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.poll).not.toHaveBeenCalled();

    let clock = 0;
    const slow = fakeApi([{ retryMs: 1 }, { retryMs: 1 }]);
    slow.poll.mockImplementation(async () => {
      clock += SIGN_IN_TIMEOUT_MS;
      return { retryMs: 1 };
    });
    await expect(runConnectSignIn(slow, new Set(), { onPrompt: vi.fn(), signal: new AbortController().signal }, () => clock))
      .rejects.toThrow('Sign-in timed out');
    expect(slow.pair).not.toHaveBeenCalled();
  });
});

describe('setup with live sources', () => {
  const http = vi.fn<typeof fetch>();
  const sent: { name: string; body: unknown }[] = [];

  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal('fetch', http);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stubWindow();
    http.mockImplementation(async (url, init) => {
      const name = `${init?.method ?? 'GET'} ${String(url)}`;
      sent.push({ name, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (name === 'GET /api/environments') return json(list([machine(), machine({ id: 'env-lab', name: 'Home lab' })]));
      if (name === 'GET /api/connectors') {
        return json({ t3Bridge: { available: true, servers: [t3Server()] }, connectors: [], remoteMcps: [], dismissedNudges: [], healthAlerts: [] });
      }
      if (name.startsWith('PATCH /api/environments/')) return json({ environment: machine() });
      if (name === 'POST /api/environments/pair') return json({ environment: machine({ id: 'env-new', name: 'New box' }) });
      throw new Error(`Unexpected request ${name}`);
    });
  });

  afterEach(async () => {
    await unmountAll();
    http.mockReset();
    vi.unstubAllGlobals();
  });

  async function mountSources(mode: OnboardingMode | null) {
    const box: { sources: OnboardingSources | null } = { sources: null };
    const screen = await mount(() => {
      box.sources = useOnboardingSources(mode);
      return null;
    });
    await settle();
    return { box, screen };
  }

  it('gives a first run the real machines and T3 servers, and applies the map only when asked', async () => {
    const { box } = await mountSources('first-run');
    const sources = box.sources!;
    expect(sources.environments?.map((env) => env.id)).toEqual(['env-build', 'env-lab']);
    expect(sources.t3Mcps).toEqual([{ id: 'linear', label: 'linear', detail: 'issues, cycles' }]);
    sources.onEnvironmentsChange?.({ routes: { 'env-build': 'lan' }, excluded: ['env-lab'] });
    expect(sent.filter(({ name }) => name.startsWith('PATCH'))).toEqual([]);

    let problem: string | null = 'unset';
    await call(async () => {
      problem = await box.sources!.applyChoices();
    });
    expect(problem).toBeNull();
    expect(sent.filter(({ name }) => name.startsWith('PATCH'))).toEqual([
      { name: 'PATCH /api/environments/env-build', body: { preferredRoute: 'lan' } },
      { name: 'PATCH /api/environments/env-lab', body: { enabled: false } },
    ]);
  });

  it('pairs a machine directly and refreshes the map', async () => {
    const { box } = await mountSources('first-run');
    let message = '';
    await call(async () => {
      message = await box.sources!.onDirectPair!({ kind: 'code', value: 'K7Q2-9XPA', url: 'http://192.168.1.20:3773' });
    });
    expect(message).toBe('Paired New box.');
    expect(sent.find(({ name }) => name === 'POST /api/environments/pair')?.body)
      .toEqual({ mode: 'direct', url: 'http://192.168.1.20:3773', code: 'K7Q2-9XPA' });
    expect(sent.filter(({ name }) => name === 'GET /api/environments')).toHaveLength(2);
  });

  it('pairs this device with its own T3 in a first run, and says whether sign-in is set up', async () => {
    const { box } = await mountSources('first-run');
    expect(box.sources!.connectAvailable).toBe(true);
    expect(box.sources!.thisDevice).toBeNull();
    let message = '';
    await call(async () => {
      message = await box.sources!.onConnectLocal!();
    });
    expect(message).toBe('Connected New box.');
    expect(sent.find(({ name }) => name === 'POST /api/environments/pair')?.body).toEqual({ mode: 'local' });
    // Loaded, checked again before pairing, then refreshed.
    expect(sent.filter(({ name }) => name === 'GET /api/environments')).toHaveLength(3);
  });

  it('does not pair this device again when the server lists it before the screen has', async () => {
    const { box } = await mountSources('first-run');
    expect(box.sources!.thisDevice).toBeNull();
    // The server paired this device on its own after the screen loaded its list.
    const here = machine({ id: 'env-here', name: 'This laptop', routes: [route('local')], activeRoute: 'local', thisDevice: true });
    const answer = http.getMockImplementation()!;
    http.mockImplementation(async (url, init) => {
      if (`${init?.method ?? 'GET'} ${String(url)}` === 'GET /api/environments') {
        sent.push({ name: 'GET /api/environments', body: undefined });
        return json(list([machine(), here]));
      }
      return answer(url, init);
    });
    let message = '';
    await call(async () => {
      message = await box.sources!.onConnectLocal!();
    });
    expect(message).toBe('Connected This laptop.');
    expect(sent.filter(({ name }) => name === 'POST /api/environments/pair')).toEqual([]);
    expect(box.sources!.thisDevice).toEqual({ name: 'This laptop', status: 'online' });
  });

  it('reads the machine list again while a machine is still connecting, and stops once none is or setup closes', async () => {
    vi.useFakeTimers();
    try {
      const here = (status: EnvironmentView['status']) =>
        machine({ id: 'env-here', name: 'This laptop', routes: [route('local')], activeRoute: 'local', thisDevice: true, status });
      const answers = [here('connecting'), here('connecting'), here('online')];
      const answer = http.getMockImplementation()!;
      http.mockImplementation(async (url, init) => {
        if (`${init?.method ?? 'GET'} ${String(url)}` === 'GET /api/environments') {
          sent.push({ name: 'GET /api/environments', body: undefined });
          return json(list([answers.length > 1 ? answers.shift()! : answers[0]]));
        }
        return answer(url, init);
      });
      const reads = () => sent.filter(({ name }) => name === 'GET /api/environments').length;
      const box: { sources: OnboardingSources | null; setMode: (mode: OnboardingMode | null) => void } = {
        sources: null,
        setMode: () => undefined,
      };
      await mount(() => {
        const [mode, setMode] = useState<OnboardingMode | null>('first-run');
        box.setMode = setMode;
        box.sources = useOnboardingSources(mode);
        return null;
      });
      await settle();
      expect(box.sources!.thisDevice).toEqual({ name: 'This laptop', status: 'connecting' });
      await act(async () => { await vi.advanceTimersByTimeAsync(LIST_RECHECK_MS * 2); });
      expect(box.sources!.thisDevice).toEqual({ name: 'This laptop', status: 'online' });
      const settled = reads();
      await act(async () => { await vi.advanceTimersByTimeAsync(LIST_RECHECK_MS * 5); });
      expect(reads()).toBe(settled);

      // Setup closed while a machine connects: nothing more is read.
      answers.splice(0, answers.length, here('connecting'));
      await call(async () => { await box.sources!.onDirectPair!({ kind: 'link', value: 'https://t3.example/pair#token=x' }); });
      expect(box.sources!.thisDevice).toEqual({ name: 'This laptop', status: 'connecting' });
      await call(() => box.setMode(null));
      const closed = reads();
      await act(async () => { await vi.advanceTimersByTimeAsync(LIST_RECHECK_MS * 5); });
      expect(reads()).toBe(closed);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a preview read but never pair or change a machine', async () => {
    const { box } = await mountSources('preview');
    const sources = box.sources!;
    expect(sources.environments?.map((env) => env.id)).toEqual(['env-build', 'env-lab']);
    expect(sources.onSignInT3Connect).toBeUndefined();
    expect(sources.onDirectPair).toBeUndefined();
    expect(sources.onConnectLocal).toBeUndefined();
    // A preview keeps the map's choices so its screens stay consistent, and applies none of them.
    await call(() => sources.onEnvironmentsChange({ routes: { 'env-build': 'lan' }, excluded: ['env-lab'] }));
    expect(box.sources!.selection).toEqual({ routes: { 'env-build': 'lan' }, excluded: ['env-lab'] });
    await call(() => box.sources!.applyChoices());
    expect(sent.filter(({ name }) => name !== 'GET /api/environments' && name !== 'GET /api/connectors')).toEqual([]);
  });

  it('keeps the map\'s choices while setup is open, and starts the next setup without them', async () => {
    const box: { sources: OnboardingSources | null; setMode: (mode: OnboardingMode | null) => void } = {
      sources: null,
      setMode: () => undefined,
    };
    await mount(() => {
      const [mode, setMode] = useState<OnboardingMode | null>('first-run');
      box.setMode = setMode;
      box.sources = useOnboardingSources(mode);
      return null;
    });
    await settle();
    const choice = { routes: { 'env-build': 'lan' as const }, excluded: ['env-lab'] };
    await call(() => box.sources!.onEnvironmentsChange(choice));
    expect(box.sources!.selection).toEqual(choice);

    // Closed without finishing: the next setup shows the machines as they are.
    await act(async () => box.setMode(null));
    expect(box.sources!.selection).toEqual(choice);
    await act(async () => box.setMode('first-run'));
    await settle();
    expect(box.sources!.selection).toEqual({ routes: {}, excluded: [] });

    // Applied once, then cleared, so a second apply changes nothing.
    await call(() => box.sources!.onEnvironmentsChange(choice));
    await call(() => box.sources!.applyChoices());
    expect(box.sources!.selection).toEqual({ routes: {}, excluded: [] });
    await call(() => box.sources!.applyChoices());
    expect(sent.filter(({ name }) => name.startsWith('PATCH'))).toHaveLength(2);
  });

  it('reads nothing while setup is closed', async () => {
    await mountSources(null);
    expect(http).not.toHaveBeenCalled();
  });
});
