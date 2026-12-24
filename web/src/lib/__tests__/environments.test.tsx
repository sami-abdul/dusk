import { act, useState, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPLY_MAX_CHARS, type MachineConnection, type PairRequest, type SetupMapMachine } from '@dusk/shared';
import { CardDrafts } from '@/components/comms/CardDrafts';
import { AddEnvironmentModal } from '@/components/environments/AddEnvironmentModal';
import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { EnvironmentsListView, MachineButton, type Controls } from '@/components/environments/EnvironmentsListView';
import { EnvironmentsMapView, placeCards } from '@/components/environments/EnvironmentsMapView';
import { draftStorageKey } from '@/components/decision/logic';
import { CardDetail } from '@/components/inbox/CardDetail';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { linkedMachine, machine, setupMap } from '@/components/onboarding/__tests__/fixtures';
import {
  byAttr, byType, call, click, findAll, json, mount, reply, settle, stubWindow, type, unmountAll, type Mounted, type Props,
} from '@/components/onboarding/__tests__/harness';
import { Tabs } from '@/components/ui/tabs';
import { MACHINES_MOVING_MS } from '@/hooks/use-machines';
import { api } from '@/lib/api';
import { clearAllScopedDrafts, hasUnsentComposerInput, sha256Hex, writeCardDraft } from '@/lib/draft-store';
import type { MachineList, Machine, Source } from '@/lib/environments-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { unreachable } from '@/lib/reach';
import type { CommsItem, DashboardSnapshot, InboxCard } from '@/lib/types';
import { groupCommsPeople } from '../comms';
import { endDraft, heldDrafts, holdDraft, readHolds } from '../comms-held-drafts';
import { draft } from './comms-builders';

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
const asleep = linkedMachine('Barn', { state: 'asleep', reason: 'Asleep or offline. Wake it, then try again.' });

const listOf = (...environments: Machine[]): MachineList => ({
  environments, links: [], profile: { state: 'bound', boundEnvironmentId: laptop.id, message: null },
  summary: { total: environments.length, online: environments.length, links: 0, degraded: 0, disabled: 0, discovered: 0 },
});
const render = (child: React.ReactNode) => renderToStaticMarkup(<FluidProvider>{child}</FluidProvider>);
const controls = (over: Partial<Controls> = {}): Controls => ({ busy: false, add: vi.fn(), connect: vi.fn(), run: vi.fn(), say: vi.fn(), ...over });
/** Where the person ends this app's access in the T3 of a machine they disconnected. */
const REVOKE = "To end Dusk's access there too, open Settings, Sharing & access in T3 on Studio and revoke Dusk, or Inbox from an earlier version.";

describe('Connections', () => {
  const http = vi.fn<typeof fetch>();
  /** What the server says, and what it was asked to do. */
  let state: { machines: SetupMapMachine[]; list: MachineList; tailscale?: boolean };
  let asked: string[];

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', http);
    stubWindow();
    asked = [];
    state = { machines: [here, paired, attic, asleep], list: listOf(laptop, studio) };
    http.mockImplementation(async (url, init) => {
      const name = `${init?.method ?? 'GET'} ${String(url).replace('/api/environments', '')}`;
      if (name === 'GET /setup-map') return reply(setupMap(state.machines, false, state.tailscale));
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
      'Attic', 'Connects over Tailscale. After that, T3 Connect works too, if it is on there.', 'Barn',
      'Asleep or offline. Wake it, then try again.', 'A green line is the route in use.']) {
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

  it('offers a look through Tailscale only where Tailscale is on', async () => {
    const button = 'Look for more through Tailscale';
    expect((await open()).markup()).toContain(button);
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

describe('a card from another machine', () => {
  const askCard = (source: Partial<Source> = {}, change: object = {}) => ({
    id: '@workstation-alpha/shared/first-ask', title: 'Colours of the sh', threadTitle: 'Colours of the shop', summary: 'Choose a colour', body: 'Choose a colour',
    threadLink: 't3-thread://v2/workstation-alpha/shared', status: 'open' as const, priority: 'high' as const, askMessageId: 'second-ask', items: [],
    kind: 'decision' as const, workspace: 'work',
    updatedAt: '2026-12-01T09:00:00.000Z', snoozedUntil: null, resolutionNote: null, metadata: { environment: {
      environmentId: 'workstation-alpha', threadId: 'shared', askId: 'second-ask', environmentName: 'Studio', linkOut: 'web', ...source } },
    ...change,
  }) as unknown as InboxCard;

  /** The server's answer once a card was changed or answered, with the card as it is then. */
  const taken = (card: object) => {
    const none = ['workspaces', 'workstreams', 'projects', 'comms', 'health', 'subscriptions', 'trackers', 'rules', 'recentAudit'];
    return { ok: true, snapshot: { ...Object.fromEntries(none.map((list) => [list, []])), counts: {}, pushStatus: {}, voiceStatus: {},
      syncedAt: '2026-12-01T09:05:00.000Z', cards: [{ ...card, updatedAt: '2026-12-01T09:05:00.000Z' }] } };
  };
  it('takes a reply also while the machine is away, and none to a request that T3 has to answer', () => {
    const detail = (source: Partial<Source>) => render(<EnvironmentCard onBack={() => {}} onSnapshot={() => {}} card={askCard(source)} />);
    expect(detail({})).toContain('Review reply');
    expect(detail({})).toContain('https://app.t3.codes/threads/workstation-alpha/shared');
    expect(detail({})).toContain('>Colours of the shop</h2>');
    expect(detail({ stale: true })).toContain('Out of date');
    expect(detail({ stale: true })).toContain('<textarea');
    expect(detail({ request: true })).not.toContain('<textarea');
    expect(detail({ signIn: true })).toContain('Manage connections');
    const readOnly = detail({ readOnly: true });
    expect(readOnly).toContain('Studio can be read, but not answered from here.');
    expect(readOnly).toContain('Allow replies in Connections');
    expect(readOnly).toContain('Choose a colour');
    expect(readOnly).not.toContain('<textarea');
  });

  /** A draft in Comms, and the card that asks for it. */
  const drafted = () => {
    const message = draft({ id: 'dana-draft', contact: 'Dana Reyes', threadId: '@workstation-alpha/shared', text: 'Hi Dana, the shop is ready.' });
    const { metadata } = askCard();
    const card = askCard({}, { kind: 'outbound_draft', threadId: '@workstation-alpha/shared', metadata: { ...metadata, draftId: 'dana-draft' } });
    return { message, card };
  };

  it('has for a draft what Comms has for it, beside the box for an answer', () => {
    const { message, card } = drafted();
    const detail = (comms: CommsItem[], shown = card) =>
      render(<EnvironmentCard onBack={() => {}} onSnapshot={() => {}} card={shown} comms={comms} stamp="2026-12-01T09:00:00.000Z" />);
    const html = detail([message]);
    expect(html).toContain('For Dana Reyes · WhatsApp');
    expect(html).toContain('Hi Dana, the shop is ready.</textarea>');
    for (const part of ['data-copy-draft', 'data-ask-changes', 'data-confirm-slider']) expect(html).toContain(part);
    expect(html).toContain('Review reply');
    // Confirmed in another window, or the draft of another card.
    for (const comms of [[{ ...message, state: 'approved' as const }], [{ ...message, id: 'other-draft' }], []]) {
      expect(detail(comms)).not.toContain('data-draft-composer');
    }
    expect(detail([message], { ...card, status: 'done' })).not.toContain('data-draft-composer');
  });

  it('has every draft of its message, as they were written, until each is dealt with, as the full card has them', () => {
    const { message, card } = drafted();
    const second = { ...message, id: 'dana-second', fullText: 'Hi Dana, want to see the shop?' };
    const metadata = { ...card.metadata, draftIds: ['dana-draft', 'dana-second'], draftBody: message.fullText };
    const body = ['Two ways to say it.', ...[message, second].map((one) => `**Draft for Dana Reyes, WhatsApp**\n\n${one.fullText}`),
      'NEEDS YOU\nNeeds operator: Which one shall I send?'].join('\n\n');
    const shown = { ...card, metadata, body, askMessageId: 'asks', askCreatedAt: message.createdAt };
    const linked = (comms: CommsItem[]) => render(<EnvironmentCard onBack={() => {}} onSnapshot={() => {}} card={shown} comms={comms} />);
    const full = (comms: CommsItem[]) => render(<CardDetail card={{ ...shown, metadata: { ...metadata, environment: undefined } }} snapshot={
      { cards: [], workstreams: [], workspaces: [], projects: [], health: [], comms, subscriptions: [], trackers: [], rules: [],
        voiceStatus: { available: false, model: 'none' } } as unknown as DashboardSnapshot}
      nowMs={Date.parse(message.createdAt)} workspaceLabel={null} threadCount={1} threadFilterActive={false} onToggleThreadFilter={() => {}}
      keysEnabled={false} onSnapshot={() => {}} onOpenHealth={() => {}} onBack={() => {}} />);
    const fields = (html: string) => [...html.matchAll(/<textarea[^>]*data-draft-editor[^>]*>([^<]*)</g)].map((match) => match[1]);
    for (const page of [linked, full]) {
      const both = page([second, message]);
      expect(fields(both)).toEqual([message.fullText, second.fullText]);
      expect(both.match(/data-confirm-slider/g)).toHaveLength(2);
      expect(both).toContain('aria-label="Draft 2 of 2"');
      const last = page([second, { ...message, state: 'approved' }]);
      expect(fields(last)).toEqual([second.fullText]);
      expect(last).not.toContain('aria-label="Draft 1 of');
    }
    // The question stands above them once, without their words.
    const html = full([message, second]);
    expect(html.split(message.fullText)).toHaveLength(2);
    expect(html).toContain('Two ways to say it.');
    expect(html).toContain('Ask the agent to revise a draft');
  });

  describe('the buttons of a paired machine\'s card', () => {
    afterEach(async () => {
      await unmountAll();
      clearAllScopedDrafts();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    /** What a browser keeps for a tab. */
    const storage = () => {
      const kept = new Map<string, string>();
      return { get length() { return kept.size; }, key: (at: number) => [...kept.keys()][at] ?? null, getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
    };
    const buttons = (html: string) => [...html.matchAll(/data-action="(\w+)"/g)].map((match) => match[1]);
    const detail = (source: Partial<Source>, change: object = {}) =>
      render(<EnvironmentCard onBack={() => {}} onSnapshot={() => {}} card={askCard(source, change)} />);

    it('are those of every card, also for a question and while the machine is away, and none for a sign-in', () => {
      const all = ['done', 'snooze', 'priority', 'hide'];
      for (const source of [{}, { stale: true }, { request: true }]) expect(buttons(detail(source))).toEqual(all);
      expect(buttons(detail({ signIn: true }))).toEqual([]);
    });

    it('are Reopen alone, with how the card was dealt with and no text box, once a person took it off the list', () => {
      // The person's own press needs no reason.
      for (const [status, note, says] of [['done', 'marked_done_in_inbox', 'Done'], ['hidden', 'hidden_by_operator', 'Hidden'],
        ['hidden', 'batch_hidden_in_inbox', 'Hidden']]) {
        const closed = detail({}, { status, resolutionNote: note });
        expect(buttons(closed)).toEqual([]);
        expect(closed).toContain('Reopen');
        expect(closed).toContain(`<span>${says}</span>`);
        expect(closed).not.toContain('<textarea');
      }
    });

    it('are gone once the agent no longer waits, and the card says why', () => {
      const ended = (note: string) => detail({}, { status: 'done', resolutionNote: note, metadata: { ...askCard().metadata, closedByThread: { note } } });
      for (const [note, says] of Object.entries({ answered_in_t3: 'answered in T3', answered_in_dusk: 'answered here',
        t3_request_completed: 'no longer asked in T3', machine_removed: 'its machine was taken out of Connections' })) {
        expect(ended(note)).toContain('Done · ' + says);
        expect(ended(note)).not.toContain('Reopen');
        expect(ended(note)).not.toContain('<textarea');
      }
      // What a person answered stays as they wrote it.
      expect(detail({}, { status: 'done', resolutionNote: 'Use snake_case, and keep max_items.' })).toContain('Done · Use snake_case, and keep max_items.');
    });

    it('leave a draft that was copied here to Comms, which asks whether it was sent once it closed', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const { message, card } = drafted();
      const page = await mount(() => EnvironmentCard({ card, comms: [message], people: groupCommsPeople([message]), onBack: () => {}, onSnapshot: () => {} }));
      const drafts = byType(page.view(), CardDrafts) as ComponentProps<typeof CardDrafts>;
      await mount(() => CardDrafts(drafts));
      expect(heldDrafts(readHolds())).toEqual([]);
      holdDraft(message.id, { mayBeOut: true });
      expect(heldDrafts(readHolds())).toMatchObject([{ item: message, person: { name: 'Dana Reyes' } }]);
      endDraft(message.id);
    });

    it('change the card by its own ID as it is shown, and Undo takes that back', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const card = askCard();
      const { ok, snapshot } = taken({ ...card, status: 'done', resolutionNote: 'marked_done_in_inbox' });
      const sent: [string, unknown][] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        sent.push([decodeURIComponent(url), JSON.parse(String(init.body))]);
        return json({ ok, snapshot });
      });
      const told = vi.spyOn(toastModule, 'toast').mockReturnValue('toast-1');
      const shown = vi.fn();
      const page = await mount(() => EnvironmentCard({ card, onBack: () => {}, onSnapshot: shown }));
      const actions = findAll(page.view(), (el) => el.type instanceof Function && el.type.name === 'LinkedCardActions')[0];
      const bar = await mount(() => (actions.type as (props: Props) => React.ReactNode)(actions.props));
      await click(byAttr(bar.view(), 'data-action', 'done'));
      await vi.waitFor(() => expect(shown).toHaveBeenCalledWith(snapshot));
      expect(sent).toEqual([['/api/cards/@workstation-alpha/shared/first-ask/status', {
        status: 'done', note: 'marked_done_in_inbox', expectedStatus: 'open', expectedUpdatedAt: card.updatedAt, expectedAskMessageId: 'second-ask' }]]);
      const { action } = told.mock.calls[0][1] as unknown as { action: { label: string; onAction(): Promise<void> } };
      expect([told.mock.calls[0][0], action.label]).toEqual(['Marked done', 'Undo']);
      await action.onAction();
      // It names no ask: the agent may have asked again by now, and the card then comes back with that ask.
      expect(sent[1]).toEqual(['/api/cards/@workstation-alpha/shared/first-ask/status', {
        status: 'open', expectedStatus: 'done', expectedResolutionNote: 'marked_done_in_inbox', expectedSnoozedUntil: null }]);
    });

    /** A card on the page. The server gives the answers in turn, and `sent` holds what the page asked of it. */
    const opened = async (answers: (Response | Error)[], first = askCard()) => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow({ sessionStorage: storage() });
      const sent: Record<string, unknown>[] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        sent.push({ url: decodeURIComponent(url), ...JSON.parse(String(init.body)) });
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return answer;
      });
      const told = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
      const shown = vi.fn();
      const now = { card: first, redraw: () => {} };
      const open = () => mount(() => {
        const [, count] = useState(0);
        now.redraw = () => count((n) => n + 1);
        return EnvironmentCard({ card: now.card, onBack: () => {}, onSnapshot: shown });
      });
      return { sent, told, shown, now, open, page: await open() };
    };
    const box = (page: Mounted) => findAll(page.view(), (el) => el.type === 'textarea')[0]?.props;
    const button = (page: Mounted, label: string) => findAll(page.view(), (el) => el.props.children === label && Boolean(el.props.onClick))[0]?.props;
    const send = async (page: Mounted, last = 'Confirm and send') => {
      await click(button(page, 'Review reply'));
      await click(button(page, last));
    };

    it('send a reply as every other card does, for the ask the card shows, which may be newer than the card', async () => {
      const answered = taken({ ...askCard(), status: 'done' });
      const { page, sent, told, shown } = await opened([json(answered)]);
      await type(box(page), ' Blue, please. ');
      await send(page);
      expect(sent).toEqual([expect.objectContaining({ url: '/api/cards/@workstation-alpha/shared/first-ask/reply',
        message: 'Blue, please.', expectedAskMessageId: 'second-ask', expectedTextHash: sha256Hex('Choose a colour'), markDone: true,
        clientRequestId: expect.any(String) })]);
      expect(shown).toHaveBeenCalledWith(answered.snapshot);
      // The card closes and the next one opens, so the notice is what the person sees.
      expect(told.mock.calls.map(([title]) => title)).toEqual(['Reply sent to Studio']);
    });

    it('keep a half-typed reply, and one that did not go out, when the card leaves the page, and not one that was sent', async () => {
      const { page, sent, open } = await opened([
        json({ error: 'Studio is offline.', repeat: true, mayHaveArrived: false }, 503), json(taken({ ...askCard(), status: 'done' }))]);
      await type(box(page), 'Blue, pl');
      await unmountAll();
      for (const left of ['Blue, pl', '']) {
        const again = await open();
        expect(box(again).value).toBe('Blue, pl');
        await send(again);
        await unmountAll();
        expect(box(await open()).value).toBe(left);
        await unmountAll();
      }
      // The second try is the same message to T3, which takes it once.
      expect(sent[1]).toEqual(sent[0]);
    });

    it('keep a half-typed reply in its box when the machine takes no more replies from here', async () => {
      const { page, now } = await opened([]);
      await type(box(page), 'Blue, pl');
      now.card = askCard({ readOnly: true });
      await act(async () => now.redraw());
      expect(box(page).value).toBe('Blue, pl');
      await type(box(page), '');
      expect(box(page)).toBeUndefined();
      expect(page.markup()).toContain('Studio can be read, but not answered from here.');
    });

    it('say what became of a reply that did not go through, with its text still in the box', async () => {
      const once = 'You can send it again. It arrives only once.';
      const failed = (status: number, error: string, repeat: boolean, mayHaveArrived: boolean) => json({ error, repeat, mayHaveArrived }, status);
      for (const [answer, title, says] of [
        [failed(503, 'Studio is offline.', true, false), 'Not sent', 'Studio is offline. ' + once],
        [failed(503, 'T3 did not answer in time.', true, true), 'Not known yet whether it arrived', 'T3 did not answer in time. ' + once],
        [new TypeError('Failed to fetch'), 'Not known yet whether it arrived', `${unreachable()} ${once}`],
        [new Response('<html>Bad gateway</html>', { status: 502 }), 'Not known yet whether it arrived', `${unreachable()} ${once}`],
        [new Response('{"ok":', { status: 200 }), 'Not known yet whether it arrived', 'The connection broke before an answer came. ' + once],
        [failed(409, 'This card was already answered.', false, false), 'Not sent', 'This card was already answered.'],
        [failed(409, 'This card was already answered.', false, true), 'It may have arrived. Look in T3 before you send it again.', 'This card was already answered.'],
      ] as [Response | Error, string, string][]) {
        const { page, told, shown } = await opened([answer]);
        await type(box(page), 'Blue, please.');
        await send(page);
        const notice = render(findAll(page.view(), (el) => (el.type as { name?: string }).name === 'NotSent')[0]);
        expect(notice.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').split('|').filter(Boolean).join(' ')).toBe(title + ' ' + says);
        expect(box(page).value).toBe('Blue, please.');
        expect(button(page, 'Send again')).toBeDefined();
        expect([told, shown].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
        await click(button(page, 'Edit'));
        expect(hasUnsentComposerInput()).toBe(true);
        await type(box(page), '');
        expect(findAll(page.view(), (el) => (el.type as { name?: string }).name === 'NotSent')).toEqual([]);
        // An emptied box is no unsent work, whatever became of the reply.
        expect(hasUnsentComposerInput()).toBe(false);
        await unmountAll();
        vi.restoreAllMocks();
      }
    });

    it('send the same words for the same ask as one message, and other words or another ask as a new one', async () => {
      const away = () => json({ error: 'Studio is offline.', repeat: true, mayHaveArrived: false }, 503);
      const { page, sent, now } = await opened([away(), away(), away(), away()]);
      await type(box(page), 'Blue');
      await send(page);
      await click(button(page, 'Send again'));
      await click(button(page, 'Edit'));
      await type(box(page), 'Blue, please.');
      await send(page);
      await click(button(page, 'Edit'));
      now.card = askCard({ askId: 'third-ask' }, { askMessageId: 'third-ask' });
      await type(box(page), 'Blue, please.');
      await send(page);
      const [first, again, edited, newer] = sent.map(({ clientRequestId }) => clientRequestId);
      expect(again).toBe(first);
      expect(new Set([first, edited, newer]).size).toBe(3);
      expect(sent.map(({ expectedAskMessageId }) => expectedAskMessageId)).toEqual(['second-ask', 'second-ask', 'second-ask', 'third-ask']);
    });

    it('keep a card open after a question back, with an empty box for the answer', async () => {
      const card = askCard();
      const { page, sent, now } = await opened([json({ ...taken(card), keptOpen: true }), json(taken({ ...card, status: 'done' }))], card);
      await type(box(page), 'Which blue?');
      await send(page);
      now.card = { ...card, updatedAt: '2026-12-01T09:05:00.000Z' };
      expect(page.markup()).toContain('Sent to Studio. This card stays open.');
      expect(box(page).value).toBe('');
      await type(box(page), 'The dark one.');
      expect(page.markup()).not.toContain('This card stays open.');
      await send(page);
      expect(sent.map(({ message }) => message)).toEqual(['Which blue?', 'The dark one.']);
      expect(sent[1].clientRequestId).not.toBe(sent[0].clientRequestId);
      expect(page.markup()).toContain('Reply sent to Studio.');
    });

    it('takes text for a newer ask as written for that ask when it came while the reply was on its way', async () => {
      let arrives = (_: Response) => {};
      const { page, sent, now, open } = await opened([new Promise<Response>((resolve) => { arrives = resolve; }) as never]);
      await type(box(page), 'Blue');
      await send(page);
      expect(sent).toHaveLength(1);
      now.card = askCard({ askId: 'third-ask' }, { askMessageId: 'third-ask' });
      await act(async () => now.redraw());
      await act(async () => arrives(json(taken(now.card))));
      await vi.waitFor(() => expect(box(page).value).toBe(''));
      await type(box(page), 'Large');
      await unmountAll();
      const again = await open();
      expect(box(again).value).toBe('Large');
      expect(again.markup()).not.toContain('The ask changed');
    });

    it('say how much too long a reply is, and take one that just fits', async () => {
      const { page } = await opened([]);
      await type(box(page), 'x'.repeat(REPLY_MAX_CHARS + 1200) + ' ');
      expect(page.markup()).toContain((1200).toLocaleString() + ' characters too long.');
      expect(button(page, 'Review reply').disabled).toBe(true);
      await type(box(page), 'x'.repeat(REPLY_MAX_CHARS + 1));
      expect(page.markup()).toMatch(/>\s*1 character too long\./);
      await type(box(page), 'x'.repeat(REPLY_MAX_CHARS) + '\n');
      expect(page.markup()).not.toContain('too long');
      expect(button(page, 'Review reply').disabled).toBe(false);
    });

    it('share a half-typed reply with the full card, which shows the same card while this computer\'s history can be read', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const card = askCard({}, { kind: 'decision', workspace: 'all', threadId: 'shared', channel: 'T3 Thread', sender: 'Colours of the shop',
        askCreatedAt: '2026-12-01T09:00:00.000Z', buriedTurns: 0, appliedRuleIds: [] });
      const snapshot = { cards: [card], workstreams: [], workspaces: [], projects: [], health: [], comms: [], subscriptions: [], trackers: [], rules: [],
        voiceStatus: { available: false, model: 'none' } } as unknown as DashboardSnapshot;
      const full = () => render(<CardDetail card={{ ...card, metadata: {} }} snapshot={snapshot}
        nowMs={Date.parse('2026-12-01T10:00:00.000Z')} workspaceLabel={null} threadCount={1} threadFilterActive={false} onToggleThreadFilter={() => {}}
        keysEnabled={false} onSnapshot={() => {}} onOpenHealth={() => {}} onBack={() => {}} />);
      const linked = async () => {
        const page = await mount(() => EnvironmentCard({ card, onBack: () => {}, onSnapshot: () => {} }));
        return findAll(page.view(), (el) => el.type === 'textarea')[0].props;
      };
      expect(full()).not.toContain('Blue, pl');
      await type(await linked(), 'Blue, pl');
      await unmountAll();
      expect(full()).toMatch(/<textarea[^>]*>Blue, pl</);
      const keep = (draft: object) => writeCardDraft(draftStorageKey(card.id), JSON.stringify({ askMessageId: card.askMessageId, rows: {}, reopened: [], note: '', ...draft }));
      keep({ note: 'Blue, please.' });
      expect(full()).toMatch(/<textarea[^>]*>Blue, please.</);
      expect((await linked()).value).toBe('Blue, please.');
      await unmountAll();
      // The full card has a box for each question as well. Here all of it is in the one box, and it is one reply once it was edited.
      card.items = ['Choose a colour', 'Choose a font'].map((ask) => ({ ask, defaultAction: 'wait', reversible: false, deadlinePkt: null }));
      keep({ rows: { 0: { choice: 'default', text: 'Red' }, 1: { choice: 'override', text: 'A plain' } }, note: 'Thank you' });
      expect(full()).toContain('>A plain</textarea>');
      const box = await linked();
      expect(box.value).toBe('2. A plain\nThank you');
      await type(box, '2. A plain one\nThank you');
      await unmountAll();
      expect((await linked()).value).toBe('2. A plain one\nThank you');
      expect(full()).toMatch(/<textarea[^>]*>2. A plain one\nThank you</);
      expect(full()).not.toContain('>A plain</textarea>');
    });

    it('review a reply again, with its text kept, when another ask takes over the card, and after a sent one', async () => {
      const newest = (askId: string) => askCard({ askId }, { askMessageId: askId });
      const { page, sent, now } = await opened([json(taken({ ...newest('third-ask'), status: 'done' }))]);
      await type(box(page), 'Blue');
      await click(button(page, 'Review reply'));
      now.card = newest('third-ask');
      await click(button(page, 'Edit'));
      expect(box(page).value).toBe('Blue');
      expect(page.markup()).toContain('The ask changed. Check your text before you send it.');
      await type(box(page), 'Blue, please.');
      expect(page.markup()).not.toContain('The ask changed');
      await click(button(page, 'Review reply'));
      const change = box(page);
      await click(button(page, 'Confirm and send'));
      expect(sent).toMatchObject([{ message: 'Blue, please.', expectedAskMessageId: 'third-ask' }]);
      expect(page.markup()).toContain('Reply sent to Studio.');
      now.card = newest('fourth-ask');
      await type(change, '');
      expect(page.markup()).not.toContain('Reply sent');
      expect(box(page).value).toBe('');
    });

    it('review a reply again, with its text kept, when the agent changes the question itself, and say which one it answers', async () => {
      const asks = (defaultAction: string) => askCard({}, { body: 'Choose a colour. I would ' + defaultAction,
        items: [{ ask: 'Choose a colour', defaultAction, reversible: true, deadlinePkt: null }] });
      const { page, sent, now } = await opened([json({ error: 'T3 did not answer in time.', repeat: true, mayHaveArrived: true }, 503),
        json(taken({ ...asks('use green'), status: 'done' }))], asks('use blue'));
      await type(box(page), 'Yes');
      await click(button(page, 'Review reply'));
      now.card = asks('use red');
      await act(async () => now.redraw());
      expect(button(page, 'Confirm and send')).toBeUndefined();
      expect(box(page)).toMatchObject({ value: 'Yes', readOnly: false });
      expect(page.markup()).toContain('The ask changed. Check your text before you send it.');
      await send(page);
      expect(page.markup()).not.toContain('The ask changed');
      // What became of the last try is still said when the question changes after it.
      now.card = asks('use green');
      await act(async () => now.redraw());
      expect(page.markup()).toContain('Not known yet whether it arrived');
      expect(page.markup()).toContain('The ask changed. Check your text before you send it.');
      await send(page, 'Send again');
      expect(sent.map(({ expectedItems }) => expectedItems)).toEqual(['use red', 'use green']
        .map((defaultAction) => [expect.objectContaining({ ask: 'Choose a colour', defaultAction })]));
      expect(page.markup()).toContain('Reply sent to Studio.');
    });

    it('look again when the server says that the question changed, and send the text for what is read then', async () => {
      const asks = (about: string) => askCard({}, { body: about + '\n\nChoose a colour' });
      const [before, after] = [asks('It is for the shop.'), asks('It is for the other shop.')];
      const says = 'The agent changed this question. Read it again, then answer.';
      const { page, sent, now, shown } = await opened([json({ error: says, repeat: false, mayHaveArrived: false }, 409),
        json(taken({ ...after, status: 'done' }))], before);
      vi.spyOn(api, 'getSnapshot').mockResolvedValue(taken(after).snapshot as never);
      shown.mockImplementation(({ cards: [card] }: DashboardSnapshot) => { now.card = card; now.redraw(); });
      await type(box(page), 'Blue');
      await send(page);
      expect(page.markup()).toContain('It is for the other shop.');
      expect(page.markup()).toContain(says);
      expect(box(page)).toMatchObject({ value: 'Blue', readOnly: false });
      await send(page, 'Send again');
      expect(sent.map(({ message, expectedTextHash }) => [message, expectedTextHash])).toEqual([before, after].map(({ body }) => ['Blue', sha256Hex(body)]));
    });

    it.each([
      ['may have arrived', true, 'The ask changed, and your last reply may already have reached the agent. Check the thread before you send it.'],
      ['did not go out', false, 'The ask changed. Check your text before you send it.'],
    ])('keep a reply that %s, and promise nothing of it, when another ask takes over the card meanwhile', async (_what, mayHaveArrived, says) => {
      const { page, now, open, sent } = await opened([json({ error: 'T3 did not answer in time.', repeat: true, mayHaveArrived }, 503),
        json(taken({ ...askCard(), status: 'done' }))]);
      await type(box(page), 'Blue');
      await send(page);
      expect(page.markup()).toContain('It arrives only once.');
      now.card = askCard({ askId: 'third-ask' }, { askMessageId: 'third-ask' });
      await click(button(page, 'Edit'));
      await unmountAll();
      // The same once the person comes back to the card.
      const again = await open();
      expect(box(again).value).toBe('Blue');
      expect(again.markup()).toContain(says);
      expect(again.markup()).not.toMatch(/Not sent|Not known yet|only once/);
      await send(again);
      expect(sent[1]).toMatchObject({ message: 'Blue', expectedAskMessageId: 'third-ask' });
      expect(sent[1].clientRequestId).not.toBe(sent[0].clientRequestId);
    });
  });
});
