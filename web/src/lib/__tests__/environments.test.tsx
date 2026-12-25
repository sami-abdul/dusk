import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, T3_DOWNLOAD, type MachineConnection, type PairRequest, type SetupMapMachine, type T3InstallState } from '@dusk/shared';
import { AddEnvironmentModal } from '@/components/environments/AddEnvironmentModal';
import { EnvironmentsListView, MachineButton, type Controls } from '@/components/environments/EnvironmentsListView';
import { EnvironmentsMapView, placeCards } from '@/components/environments/EnvironmentsMapView';
import { NoT3Here } from '@/components/environments/NoT3Here';
import { linkedMachine, machine, setupMap } from '@/components/onboarding/__tests__/fixtures';
import {
  byAttr, byType, call, click, findAll, hasAttr, json, mount, reply, settle, stubWindow, unmountAll, type Mounted,
} from '@/components/onboarding/__tests__/harness';
import { Tabs } from '@/components/ui/tabs';
import { MACHINES_MOVING_MS } from '@/hooks/use-machines';
import { ApiError } from '@/lib/api';
import type { MachineList, Machine } from '@/lib/environments-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import { t3State } from './t3-state';

const route = { health: 'healthy', mode: 'rpc', successes: 3, latencyMs: 12, checkedAt: null, lastSuccessAt: null } as const;
const connected = { state: 'connected', route: 'tailscale', reason: null, fix: null } as const;
/** The person prefers LAN, which does not answer now. */
const overTailscale = { ...connected, better: 'lan' } as const;
const studio: Machine = {
  id: 'env-studio', name: 'Studio', enabled: true, status: 'online', connection: overTailscale, kind: 'desktop',
  activeRoute: 'tailscale', preferredRoute: 'lan', localFallback: false, linkOut: 'app', addedAt: '',
  t3Version: null, switchedAt: 0, lastSyncedAt: null, linkedEnvironments: [], thisDevice: false, routes: [
    { ...route, kind: 'tailscale', origin: 'https://studio.example.ts.net' },
    { ...route, kind: 'lan', origin: 'https://studio.local:3773', health: 'offline', latencyMs: null },
  ],
};
const laptop: Machine = {
  ...studio, id: 'env-here', name: 'Laptop', thisDevice: true, activeRoute: 'local', preferredRoute: null,
  connection: { ...connected, route: 'local' }, routes: [{ ...route, kind: 'local', origin: 'http://127.0.0.1:3773' }],
};
const here = machine();
const paired = machine({ environmentId: 'env-studio', label: 'Studio', source: 'paired', connection: overTailscale });
const attic = linkedMachine('Attic');
const asleep = linkedMachine('Barn', { state: 'asleep', reason: 'Asleep, offline, or T3 is closed there. Check it, then try again.' });

const listOf = (...environments: Machine[]): MachineList => ({
  environments, links: [], profile: { state: 'bound', boundEnvironmentId: laptop.id, message: null },
  summary: { total: environments.length, online: environments.length, links: 0, degraded: 0, disabled: 0, discovered: 0 },
});
const render = (child: React.ReactNode) => renderToStaticMarkup(<T3State.Provider value={t3State()}><FluidProvider>{child}</FluidProvider></T3State.Provider>);
const controls = (over: Partial<Controls> = {}): Controls => ({ busy: false, add: vi.fn(), connect: vi.fn(), run: vi.fn(), say: vi.fn(), ...over });
/** Where the person ends this app's access in the T3 of a machine they disconnected. */
const REVOKE = `To end ${BRAND.name}'s access there too, open Settings, Sharing & access in T3 on Studio and revoke every entry that says ${BRAND.name} on Laptop.`;

describe('Connections', () => {
  const http = vi.fn<typeof fetch>();
  /** What the server says, and what it was asked to do. */
  let state: { machines: SetupMapMachine[]; list: MachineList; tailscale?: boolean; t3?: T3InstallState };
  let asked: string[];

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', http);
    stubWindow();
    asked = [];
    state = { machines: [here, paired, attic, asleep], list: listOf(laptop, studio) };
    http.mockImplementation(async (url, init) => {
      const name = `${init?.method ?? 'GET'} ${String(url).replace('/api/environments', '')}`;
      if (name === 'GET /setup-map') return reply(setupMap(state.machines, false, state.tailscale, state.t3));
      if (name === 'GET ') return reply(state.list);
      asked.push(`${name} ${String(init?.body ?? '')}`);
      if (name === 'POST /connect') {
        const ids = (JSON.parse(String(init?.body)) as { environmentIds: string[] }).environmentIds;
        state.machines = state.machines.map((m) => ids.includes(m.environmentId)
          ? { ...m, connection: { state: 'connecting', route: null, reason: null, fix: null } } : m);
      }
      if (name === 'DELETE /env-studio') return reply({ disconnected: true, note: REVOKE });
      return reply(name === 'POST /pair' ? { environment: { name: 'Barn' }, canReply: true } : setupMap(state.machines));
    });
  });

  afterEach(async () => {
    await unmountAll();
    http.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const open = async (mode: 'map' | 'list' = 'map') => {
    const screen = await mount(() => EnvironmentsMapView());
    await settle();
    if (mode === 'list') await call(byType(screen.view(), Tabs).onSelect, 1);
    await settle();
    return screen;
  };
  const listRows = (screen: Mounted) => byType(screen.view(), EnvironmentsListView) as unknown as Parameters<typeof EnvironmentsListView>[0];

  it('maps every machine with how it stands, and only the routes some machine has', async () => {
    const html = (await open()).markup();
    for (const text of ['Your T3 machines', '2 of 4 connected', 'Laptop', 'This device', 'Studio', 'Connected over Tailscale',
      'Attic', 'Connects over Tailscale. After that, T3 Connect works too, if it is turned on there.', 'Barn',
      'Asleep, offline, or T3 is closed there. Check it, then try again.', 'A green line is the route in use.']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('aria-label="Connect, Attic"');
    expect(html).toContain('aria-label="Try again, Barn"');
    expect(html).toMatch(/env-route" data-active="true"[^>]*>.*?Tailscale/);
    expect(html).toMatch(/env-route" data-active="false"[^>]*><svg[^>]*>(?:(?!<\/svg>).)*<\/svg>LAN/);
    // No machine has T3 Connect, so the map does not draw it. The machines not connected have no line.
    expect(html).not.toContain('T3 Connect</div>');
    expect(html.match(/data-loose="true"/g)).toHaveLength(2);
  });

  it('draws no routes and counts none while nothing is connected', async () => {
    state = { machines: [machine({ paired: false, connection: { state: 'ready', route: null, fix: 'press' } })], list: listOf() };
    const html = (await open()).markup();
    expect(html).toContain('0 of 1 connected');
    expect(html).toContain('aria-label="Connect, Laptop"');
    expect(html).not.toContain('class="env-route"');
    expect(html).not.toMatch(/\d+ links?\b/);
  });

  describe('on a computer without T3', () => {
    const none = machine({ paired: false, connection: { state: 'absent', route: null, reason: 'No T3 Code here.' } });
    /** The page on that computer itself, or opened from another one. */
    const openOn = async (hostname: string, next: Partial<typeof state> = {}) => {
      Object.assign(window.location, { hostname });
      state = { machines: [none], list: listOf(), t3: 'not_installed', ...next };
      return open();
    };

    it('says in one calm line how it gets one, with nothing to count, search or check', async () => {
      const screen = await openOn('localhost');
      const html = screen.markup();
      expect(html).toContain('T3 Code is not on this computer. Get it and open it once, and it shows up here by itself.');
      expect(html).toMatch(new RegExp(`<a [^>]*href="${T3_DOWNLOAD}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`));
      for (const gone of ['connected', 'Check again', 'Find a machine', 'A green line', 'role="alert"', 'No machine has that name.']) expect(html).not.toContain(gone);
      // Opened from another computer, it names the one that is meant.
      expect((await openOn('laptop.example.ts.net')).markup()).toContain('T3 Code is not on Laptop.');
      const opened = (await openOn('localhost', { t3: 'not_opened' })).markup();
      expect(opened).toContain('T3 Code is on this computer, but it has not been opened yet. Open it once, and it shows up here by itself.');
      expect(opened).not.toContain(T3_DOWNLOAD);
    });

    it('takes the pairing link of a T3 on another computer, and then shows that one', async () => {
      const screen = await openOn('localhost');
      await call(byType(screen.view(), NoT3Here).onPair);
      const dialog = byType(screen.view(), AddEnvironmentModal) as unknown as Parameters<typeof AddEnvironmentModal>[0];
      expect(dialog.machine).toBeUndefined();
      state = { ...state, machines: [none, paired], list: listOf(studio) };
      await call(dialog.pair, { mode: 'direct', link: 'https://studio.example/pair#token=abc' });
      await call(dialog.onClose, true);
      await settle();
      const html = screen.markup();
      for (const text of ['1 of 1 connected', 'Studio', 'Check again', 'T3 Code is not on this computer.']) expect(html).toContain(text);
      // This computer is no machine of the list, and the T3 elsewhere is there already.
      expect(html).not.toContain('No T3 Code here.');
      expect(html).not.toContain('My T3 is on another computer');
      expect(html).toContain(T3_DOWNLOAD);
    });
  });

  it('offers a look through Tailscale only where Tailscale is on, and labels the multi-link action clearly', async () => {
    const button = 'Look for more through Tailscale';
    const html = (await open()).markup();
    expect(html).toContain(button);
    expect(html).toContain('Add several pairing links…');
    state.tailscale = false;
    expect((await open()).markup()).not.toContain(button);
  });

  it('connects a machine from its row, follows it, and then shows its settings', async () => {
    vi.useFakeTimers();
    const screen = await open('list');
    expect(listRows(screen).rows.find((row) => row.machine === attic)?.view).toBeUndefined();
    await act(async () => listRows(screen).controls.connect('env-attic'));
    await settle();
    expect(asked).toEqual(['POST /connect {"environmentIds":["env-attic"]}']);
    expect(screen.markup()).toContain('Connecting…');
    const joined: Machine = { ...studio, id: 'env-attic', name: 'Attic' };
    state = {
      machines: state.machines.map((m) => m.environmentId === 'env-attic' ? { ...m, source: 'paired', paired: true, connection: connected } : m),
      list: listOf(laptop, studio, joined),
    };
    await act(async () => vi.advanceTimersByTime(MACHINES_MOVING_MS));
    await settle();
    expect(listRows(screen).rows.find((row) => row.machine.environmentId === 'env-attic')?.view).toEqual(joined);
    expect(screen.markup()).toContain('3 of 4 connected');
  });

  it('says after a disconnect where to end the access in T3 itself, until the next press', async () => {
    const screen = await open('list');
    // The settings of Studio, as its row shows them.
    const list = await mount(() => EnvironmentsListView(listRows(screen)));
    const settings = findAll(list.view(), (el) => el.props.view === studio)[0];
    const own = await mount(() => (settings.type as (props: unknown) => React.ReactNode)(settings.props));
    await click(byAttr(own.view(), 'aria-label', 'Disconnect Studio'));
    await click(findAll(own.view(), (el) => el.props.children === 'Disconnect machine')[0].props);
    await settle();
    expect(asked).toEqual(['DELETE /env-studio {}']);
    const said = () => findAll(screen.view(), (el) => el.props.role === 'status' && el.props.children === REVOKE);
    expect(said()).toHaveLength(1);
    await act(async () => listRows(screen).controls.connect('env-attic'));
    await settle();
    expect(said()).toHaveLength(0);
  });

  it('says it checks the machines only while it does', async () => {
    const screen = await open('list');
    let done!: () => void;
    const held = () => new Promise<void>((resolve) => { done = resolve; });
    await act(async () => listRows(screen).controls.run(held));
    expect(screen.markup()).not.toContain('Checking…');
    await act(async () => done());
    await settle();
    const answer = http.getMockImplementation()!;
    http.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/probe-all')) await held();
      return answer(url, init);
    });
    await click(findAll(screen.view(), (el) => el.props.children === 'Check again')[0].props);
    expect(screen.markup()).toContain('Checking…');
    await act(async () => done());
    await settle();
    expect(screen.markup()).toContain('Check again');
  });

  it('puts a machine that can only be read right with one button', async () => {
    const connection = { state: 'read_only', route: 'tailscale', reason: 'It can be read, but not answered.', fix: 'press' } as const;
    state = { machines: [here, { ...paired, connection }], list: listOf(laptop, { ...studio, connection }) };
    const html = (await open('list')).markup();
    expect(html).toContain('It can be read, but not answered.');
    expect(html).toContain('aria-label="Allow replies, Studio"');
    expect(html).toContain('1 of 2 connected');
    // The route it is read over is still the one in use.
    expect(html).toContain('Tailscale · in use · 12 ms');
  });

  it('shows the routes, the settings and what each does in the list', async () => {
    const html = (await open('list')).markup();
    for (const text of ['Connected over Tailscale. Switches to LAN when that answers.', 'Tailscale · in use · 12 ms', 'LAN · no answer', 'The best that answers',
      'Use this machine. Turned off, its threads leave the inbox and nothing is sent to it.', 'Test replies', 'Check now',
      'Add another address', 'aria-label="Disconnect Studio"']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('data-environments-map');
    // Only this device has T3 history here to fall back on, and only it is reached without an address.
    expect(html.match(/Keep showing its threads while T3 is closed/g)).toHaveLength(1);
    expect(html).toContain('This device · in use · 12 ms');
    const other: Machine = { ...laptop, id: 'env-studio', name: 'Studio', thisDevice: false };
    const near = { ...paired, connection: { ...connected, route: 'local' } } as const;
    const elsewhere = render(<EnvironmentsListView rows={[{ machine: near, view: other }]} controls={controls()} />);
    expect(elsewhere).toContain('Local address · in use');
    expect(elsewhere).not.toContain('Keep showing its threads');
  });

  it('says beside an address that it is not encrypted', () => {
    const view: Machine = { ...studio,
      routes: [{ ...route, kind: 'lan', origin: 'http://192.168.1.20:3773', unencrypted: true }, studio.routes[0]] };
    const machine = { ...paired, connection: { ...connected, route: 'lan' } } as const;
    const html = render(<EnvironmentsListView rows={[{ machine, view }]} controls={controls()} />);
    expect(html).toContain('LAN · in use · not encrypted · 12 ms');
    expect(html).toContain('Tailscale · 12 ms');
  });

  it('names the route in reserve, in the line of the machine and beside its address', () => {
    const connection = { ...connected, reserve: ['t3_connect' as const] };
    const view: Machine = { ...studio, connection, preferredRoute: null,
      routes: [studio.routes[0], { ...route, kind: 't3_connect', origin: 'https://prod-0a1b.t3coderelay.com', latencyMs: 80 }] };
    const html = render(<EnvironmentsListView rows={[{ machine: { ...paired, connection }, view }]} controls={controls()} />);
    expect(html).toContain('Connected over Tailscale. T3 Connect takes over if that stops.');
    expect(html).toContain('T3 Connect · in reserve · 80 ms');
  });

  it('says how a machine is reached that can be read and not answered, beside that it cannot be', () => {
    const connection: MachineConnection = { ...overTailscale, state: 'read_only', reason: 'It can be read, but not answered.', fix: 'press' };
    const html = render(<EnvironmentsListView rows={[{ machine: { ...paired, connection }, view: { ...studio, connection } }]} controls={controls()} />);
    expect(html).toContain('>It can be read, but not answered.<');
    expect(html).toContain('<p>Read over Tailscale. Switches to LAN when that answers.</p>');
  });

  it('gives each card of the map the room it is drawn with, in a map that is never low', () => {
    expect(placeCards([60])).toEqual({ height: 350, middles: [175] });
    const heights = [60, 190, 76, 449, 92];
    const { height, middles } = placeCards(heights);
    const cards = heights.map((own, i) => ({ top: middles[i] - own / 2, bottom: middles[i] + own / 2 }));
    expect(new Set(cards.slice(1).map((card, i) => card.top - cards[i].bottom))).toEqual(new Set([36]));
    expect(cards[0].top).toBe(height - cards[4].bottom);
    expect(cards[0].top).toBeGreaterThan(20);
  });

  it('says what the server says about this device, and when it does not say how the machines stand', async () => {
    const reason = 'This T3 is not the one Dusk was set up with.';
    state = { machines: [machine({ connection: { state: 'refused', route: null, reason, fix: null } })], list: listOf() };
    const screen = await open('list');
    expect(screen.markup()).toContain(reason);
    // No answer came at all, which the line on top of the page says. Here only the press says how it ended.
    http.mockImplementation(async () => { throw new TypeError('fetch failed'); });
    await act(async () => listRows(screen).controls.run(async () => { throw new TypeError('fetch failed'); }));
    await settle();
    expect(screen.markup()).toContain('Dusk did not answer. Try again.');
    expect(screen.markup()).not.toContain('Dusk does not answer.');
    expect(screen.markup()).not.toContain('fetch failed');
    http.mockImplementation(async () => json({ error: 'It broke.' }, 500));
    await act(async () => listRows(screen).controls.run(async () => undefined));
    await settle();
    expect(screen.markup()).toContain('Dusk does not answer.');
  });

  it('finds a machine by name in both views', async () => {
    const screen = await open();
    await call(byAttr(screen.view(), 'type', 'search').onChange, { target: { value: 'atti' } });
    expect(screen.markup()).toContain('Attic');
    expect(screen.markup()).not.toContain('Barn');
    await call(byAttr(screen.view(), 'type', 'search').onChange, { target: { value: 'nothing' } });
    expect(screen.markup()).toContain('No machine has that name.');
  });

  it('opens the dialog for the machine whose row asked for a link', async () => {
    const found = machine({ environmentId: 'env-found', label: 'Shelf', source: 'tailnet', paired: false, connection: { state: 'ready', route: null, fix: 'link' } });
    const on = controls();
    const button = await mount(() => MachineButton({ machine: found, controls: on }));
    await click(byAttr(button.view(), 'data-env-connect', 'env-found'));
    expect(on.add).toHaveBeenCalledWith({ machine: found });
    expect(on.connect).not.toHaveBeenCalled();

    const screen = await open();
    await click(byAttr(screen.view(), 'data-add-environment'));
    const dialog = byType(screen.view(), AddEnvironmentModal) as unknown as Parameters<typeof AddEnvironmentModal>[0];
    await call(dialog.pair, { mode: 'direct', link: 'https://barn.example/pair#token=abc' });
    expect(asked).toContain('POST /pair {"mode":"direct","link":"https://barn.example/pair#token=abc"}');
    await call(dialog.onClose, true);
    expect(findAll(screen.view(), (el) => el.type === AddEnvironmentModal)).toHaveLength(0);
  });

  describe('the pairing dialog', () => {
    /** Submits the form with these fields filled in. */
    const submit = async (dialog: Mounted, fields: Record<string, { value: string }>) =>
      call(findAll(dialog.view(), (el) => el.type === 'form')[0].props.onSubmit, {
        preventDefault() {}, currentTarget: { elements: { namedItem: (name: string) => fields[name] } },
      });

    it('takes a link first, hides what is typed, and says where to make it', async () => {
      const pair = vi.fn(async () => 'Connected Studio.');
      const onClose = vi.fn();
      const dialog = await mount(() => AddEnvironmentModal({ pair, onClose }));
      const html = dialog.markup();
      expect(html).toContain('Add a machine');
      expect(html).toContain('open Settings, Sharing &amp; access, and create a pairing link with Standard permissions. Paste it here.');
      expect(html).toContain('type="password"');
      expect(html).not.toContain('Machine address');
      await submit(dialog, { link: { value: ' https://studio.example/pair#token=abc ' } });
      expect(pair).toHaveBeenCalledWith({ mode: 'direct', environmentId: undefined, link: 'https://studio.example/pair#token=abc' });
      expect(onClose).toHaveBeenCalledWith(true);

      await click(byAttr(dialog.view(), 'data-env-pair-form'));
      expect(dialog.markup()).toContain('Machine address');
      // The example address is https, the scheme a machine across the network should use.
      expect(dialog.markup()).toContain('placeholder="https://');
      await submit(dialog, { url: { value: 'https://studio.example' }, code: { value: 'K7Q2-9XPA' } });
      expect(pair).toHaveBeenLastCalledWith({ mode: 'direct', environmentId: undefined, code: 'K7Q2-9XPA', url: 'https://studio.example' });
    });

    it('expects the machine it was opened for, and stays open with the reason when it fails', async () => {
      const pair = vi.fn(async (): Promise<string> => { throw new Error('That link belongs to another machine.'); });
      const onClose = vi.fn();
      const dialog = await mount(() => AddEnvironmentModal({ machine: attic, pair, onClose }));
      expect(dialog.markup()).toContain('Pair Attic');
      expect(dialog.markup()).toContain('In T3 on Attic, open Settings');
      await submit(dialog, { link: { value: 'https://studio.example/pair#token=abc' } });
      expect(pair).toHaveBeenCalledWith(expect.objectContaining({ environmentId: 'env-attic' }));
      expect(dialog.markup()).toContain('That link belongs to another machine.');
      expect(onClose).not.toHaveBeenCalled();
      const more = await mount(() => AddEnvironmentModal({ machine: paired, pair, onClose }));
      expect(more.markup()).toContain('Add another address for Studio');
      // One whose T3 ended the connection is paired again, which no other address would do.
      const ended = { ...paired, connection: { state: 'refused', route: null, reason: 'Its T3 ended this connection.', fix: 'link' } } as const;
      const again = await mount(() => AddEnvironmentModal({ machine: ended, pair, onClose }));
      expect(again.markup()).toContain('Pair Studio');
      expect(again.markup()).not.toContain('only when it is missing');
    });

    it('asks before a link goes over a network that is not encrypted, and closes only after the yes went through', async () => {
      const refusal = Object.assign(new ApiError('Use an https address.', 400), { unencrypted: true });
      const pair = vi.fn<(request: PairRequest) => Promise<string>>().mockRejectedValue(refusal);
      const onClose = vi.fn();
      const dialog = await mount(() => AddEnvironmentModal({ pair, onClose }));
      const link = { value: 'http://192.168.1.20:3773/pair#token=abc' };
      const request = { mode: 'direct', environmentId: undefined, link: link.value };
      const asks = () => dialog.markup().includes('This network is not encrypted. Others on it could read along or use this connection. Connect anyway?');
      await submit(dialog, { link });
      expect(asks()).toBe(true);
      expect(dialog.markup()).not.toContain('Use an https address.');
      expect([byAttr(dialog.view(), 'data-env-pair-no').autoFocus, byAttr(dialog.view(), 'data-env-pair-yes').autoFocus]).toEqual([true, undefined]);
      await submit(dialog, { link });
      await click(byAttr(dialog.view(), 'data-env-pair-no'));
      expect(asks()).toBe(false);
      await submit(dialog, { link });
      // Another link, which nobody was asked about.
      await call(findAll(dialog.view(), (el) => el.type === 'form')[0].props.onInput);
      expect(asks()).toBe(false);
      expect(pair.mock.calls).toEqual([[request], [request], [request]]);
      expect(onClose).not.toHaveBeenCalled();

      await submit(dialog, { link });
      expect(asks()).toBe(true);
      await click(byAttr(dialog.view(), 'data-env-pair-form'));
      expect(asks()).toBe(false);
      await click(byAttr(dialog.view(), 'data-env-pair-form'));

      await submit(dialog, { link });
      pair.mockResolvedValueOnce('Connected Studio.');
      await click(byAttr(dialog.view(), 'data-env-pair-yes'));
      expect(pair).toHaveBeenLastCalledWith({ ...request, unencrypted: true });
      expect(onClose).toHaveBeenCalledWith(true);

      // One question cannot stand for several addresses. Such a link stays in the field, and nothing goes on with it.
      const many = await mount(() => AddEnvironmentModal({ several: true, pair, onClose }));
      const links = { value: link.value };
      await submit(many, { links });
      expect([links.value, hasAttr(many.view(), 'data-env-pair-asks')]).toEqual([link.value, false]);
      expect(many.markup()).toContain('Connected 0 of 1. Use an https address.');
    });

    it('keeps the links that failed, with the first reason', async () => {
      const pair = vi.fn(async (request: PairRequest): Promise<string> => {
        if (request.mode !== 'direct' || request.link !== 'good') throw new Error('That code has expired.');
        return 'Connected Studio.';
      });
      const onClose = vi.fn();
      const dialog = await mount(() => AddEnvironmentModal({ several: true, pair, onClose }));
      const links = { value: 'old\n\n good \nolder' };
      await submit(dialog, { links });
      expect(links.value).toBe('old\nolder');
      expect(dialog.markup()).toContain('Connected 1 of 3. That code has expired.');
      expect(onClose).not.toHaveBeenCalled();
      await submit(dialog, { links: { value: ' ' } });
      expect(dialog.markup()).toContain('Paste one to twelve pairing links, one per line.');
    });
  });
});
