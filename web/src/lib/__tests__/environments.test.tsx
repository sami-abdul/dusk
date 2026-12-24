import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PairRequest, SetupMapMachine } from '@dusk/shared';
import { AddEnvironmentModal } from '@/components/environments/AddEnvironmentModal';
import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { EnvironmentsListView, MachineButton, type Controls } from '@/components/environments/EnvironmentsListView';
import { EnvironmentsMapView } from '@/components/environments/EnvironmentsMapView';
import { draftStorageKey } from '@/components/decision/logic';
import { CardDetail } from '@/components/inbox/CardDetail';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { linkedMachine, machine, setupMap } from '@/components/onboarding/__tests__/fixtures';
import {
  byAttr, byType, call, click, findAll, json, mount, reply, settle, stubWindow, type, unmountAll, type Mounted, type Props,
} from '@/components/onboarding/__tests__/harness';
import { Tabs } from '@/components/ui/tabs';
import { MACHINES_MOVING_MS } from '@/hooks/use-machines';
import { writeCardDraft } from '@/lib/draft-store';
import type { MachineList, Machine, Source } from '@/lib/environments-api';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const route = { health: 'healthy', mode: 'rpc', successes: 3, latencyMs: 12, checkedAt: null, lastSuccessAt: null } as const;
const connected = { state: 'connected', route: 'tailscale', reason: null, fix: null } as const;
const studio: Machine = {
  id: 'env-studio', name: 'Studio', enabled: true, status: 'online', connection: connected, kind: 'desktop',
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
const paired = machine({ environmentId: 'env-studio', label: 'Studio', source: 'paired', connection: connected });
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
      'Attic', 'Not connected yet', 'Barn', 'Asleep or offline. Wake it, then try again.', 'A green line is the route in use.']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('aria-label="Connect, Attic"');
    expect(html).toContain('aria-label="Try again, Barn"');
    expect(html).toMatch(/env-route" data-active="true"[^>]*>.*?Tailscale/);
    expect(html).toMatch(/env-route" data-active="false"[^>]*><svg[^>]*>(?:(?!<\/svg>).)*<\/svg>LAN/);
    // No machine has T3 Connect, so the map does not draw it. The machines not connected have no line.
    expect(html).not.toContain('T3 Connect');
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
    for (const text of ['Tailscale · in use · 12 ms', 'LAN · no answer', 'Uses Tailscale until LAN answers steadily.', 'The best that answers',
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
    updatedAt: '2026-12-01T09:00:00.000Z', snoozedUntil: null, resolutionNote: null, metadata: { environment: {
      environmentId: 'workstation-alpha', threadId: 'shared', askId: 'second-ask', environmentName: 'Studio', linkOut: 'web', ...source } },
    ...change,
  }) as unknown as InboxCard;

  it('keeps stale, read-only and user-only requests out of the reply flow', () => {
    const detail = (source: Partial<Source>) => render(<EnvironmentCard onBack={() => {}} onSnapshot={() => {}} card={askCard(source)} />);
    expect(detail({})).toContain('Review reply');
    expect(detail({})).toContain('https://app.t3.codes/threads/workstation-alpha/shared');
    expect(detail({})).toContain('>Colours of the shop</h2>');
    expect(detail({ stale: true })).toContain('Out of date');
    expect(detail({ stale: true })).not.toContain('<textarea');
    expect(detail({ request: true })).not.toContain('<textarea');
    expect(detail({ signIn: true })).toContain('Manage connections');
    const readOnly = detail({ readOnly: true });
    expect(readOnly).toContain('Studio can be read, but not answered from here.');
    expect(readOnly).toContain('Allow replies in Connections');
    expect(readOnly).toContain('Choose a colour');
    expect(readOnly).not.toContain('<textarea');
  });

  describe('the buttons of a paired machine\'s card', () => {
    afterEach(async () => {
      await unmountAll();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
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
    });

    it('change the card by its own ID as it is shown, and Undo takes that back', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const card = askCard();
      const after = { ...card, workspace: 'work', kind: 'decision', items: [], status: 'done', updatedAt: '2026-12-01T09:05:00.000Z' };
      const empty = ['workspaces', 'workstreams', 'projects', 'comms', 'health', 'subscriptions', 'trackers', 'rules', 'recentAudit'];
      const snapshot = { ...Object.fromEntries(empty.map((list) => [list, []])), counts: {}, pushStatus: {}, voiceStatus: {},
        syncedAt: after.updatedAt, cards: [after] };
      const sent: [string, unknown][] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        sent.push([decodeURIComponent(url), JSON.parse(String(init.body))]);
        return json({ ok: true, snapshot });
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
      expect(sent[1]).toEqual(['/api/cards/@workstation-alpha/shared/first-ask/status', {
        status: 'open', expectedStatus: 'done', expectedUpdatedAt: after.updatedAt, expectedAskMessageId: 'second-ask' }]);
    });

    it('send a reply for the ask the card shows, which may be newer than the card', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const sent: Record<string, unknown>[] = [];
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return json({ ok: true });
      });
      const told = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
      const page = await mount(() => EnvironmentCard({ card: askCard(), onBack: () => {}, onSnapshot: () => {} }));
      await type(findAll(page.view(), (el) => el.type === 'textarea')[0].props, 'Blue, please.');
      const press = (label: string) => click(findAll(page.view(), (el) => el.props.children === label && Boolean(el.props.onClick))[0].props);
      await press('Review reply');
      await press('Confirm and send');
      expect(sent).toMatchObject([{ cardId: '@workstation-alpha/shared/second-ask', threadId: 'shared', text: 'Blue, please.', confirmed: true }]);
      // The card closes and the next one opens, so the notice is what the person sees.
      expect(told.mock.calls.map(([title]) => title)).toEqual(['Reply sent to Studio']);
    });

    it('keep a half-typed reply, and one that did not go out, when the card leaves the page, and not one that was sent', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const answers = [json({ error: 'T3 is not answering right now.' }, 503), json({ ok: true })];
      vi.stubGlobal('fetch', async () => answers.shift());
      vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
      const open = () => mount(() => EnvironmentCard({ card: askCard(), onBack: () => {}, onSnapshot: () => {} }));
      const box = (page: Awaited<ReturnType<typeof open>>) => findAll(page.view(), (el) => el.type === 'textarea')[0].props;
      const send = async (page: Awaited<ReturnType<typeof open>>) => {
        for (const label of ['Review reply', 'Confirm and send']) {
          await click(findAll(page.view(), (el) => el.props.children === label && Boolean(el.props.onClick))[0].props);
        }
      };
      await type(box(await open()), 'Blue, pl');
      await unmountAll();
      for (const left of ['Blue, pl', '']) {
        const page = await open();
        expect(box(page).value).toBe('Blue, pl');
        await send(page);
        await unmountAll();
        expect(box(await open()).value).toBe(left);
        await unmountAll();
      }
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
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const sent: Record<string, unknown>[] = [];
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return json({ ok: true });
      });
      let card = askCard();
      const page = await mount(() => EnvironmentCard({ card, onBack: () => {}, onSnapshot: () => {} }));
      const box = () => findAll(page.view(), (el) => el.type === 'textarea')[0]?.props;
      const press = (label: string) => click(findAll(page.view(), (el) => el.props.children === label && Boolean(el.props.onClick))[0].props);
      await type(box(), 'Blue');
      await press('Review reply');
      card = askCard({ askId: 'third-ask' });
      await type(box(), 'Blue, please.');
      expect(page.markup()).toContain('Review reply');
      expect(page.markup()).toContain('Blue, please.');
      await press('Review reply');
      const change = box();
      await press('Confirm and send');
      expect(sent).toMatchObject([{ cardId: '@workstation-alpha/shared/third-ask' }]);
      expect(page.markup()).toContain('Reply sent to Studio.');
      card = askCard({ askId: 'fourth-ask' });
      await type(change, '');
      expect(page.markup()).not.toContain('Reply sent');
      expect(box().value).toBe('');
    });
  });
});
