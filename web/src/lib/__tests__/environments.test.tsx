import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddEnvironmentModal, expectedMachine } from '@/components/environments/AddEnvironmentModal';
import { EnvironmentsMapView } from '@/components/environments/EnvironmentsMapView';
import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { draftStorageKey } from '@/components/decision/logic';
import { CardDetail } from '@/components/inbox/CardDetail';
import { writeCardDraft } from '@/lib/draft-store';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { FluidProvider } from '@/lib/fluid-provider';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import {
  byAttr, click, findAll, json, mount, stubWindow, type, unmountAll, type Props,
} from '@/components/onboarding/__tests__/harness';
import { discoveredMachines, discoveredMatches, listMatches, type MachineList, type Machine, type Source } from '@/lib/environments-api';

const route = {
  health: 'healthy', mode: 'rpc', successes: 3, latencyMs: 12, checkedAt: null, lastSuccessAt: null,
} as const;
const host: Machine = {
  id: 'workstation-alpha', name: 'Studio', enabled: true, status: 'online', kind: 'desktop',
  activeRoute: 'tailscale', preferredRoute: 'lan', localFallback: false, linkOut: 'app', addedAt: '',
  t3Version: null, switchedAt: 0, lastSyncedAt: null, suggestedRoutes: [], linkedEnvironments: [], thisDevice: false, routes: [
    { ...route, kind: 'lan', origin: 'http://workstation.local:3773', health: 'offline', latencyMs: null },
    { ...route, kind: 'tailscale', origin: 'https://dev-laptop.example.ts.net' },
  ],
};
const initialData: MachineList = {
  environments: [host], connectAvailable: true, profile: { state: 'bound', boundEnvironmentId: host.id, message: null }, links: [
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

  it('lists a machine two machines report once, under the report that says how to reach it, as the map does', () => {
    const bare = { ...linked, status: 'unknown' as const, routeHints: [] };
    const first: Machine = { ...host, linkedEnvironments: [bare] };
    const second: Machine = { ...host, id: 'home-lab', name: 'Home lab', linkedEnvironments: [linked] };
    expect(listMatches([first, second], '')).toEqual([{ ...first, linkedEnvironments: [] }, second]);
    expect(listMatches([first, second], 'build')).toEqual([second]);
    const data = { ...initialData, environments: [first, second] };
    for (const mode of [0, 1] as const) {
      const html = render(<EnvironmentsMapView initialMode={mode === 0 ? 'map' : 'list'} initialData={data} />);
      expect(html.match(/aria-label="Pair Build box"/g)).toHaveLength(1);
    }
    const list = render(<EnvironmentsMapView initialMode="list" initialData={data} />);
    expect(list).toContain('aria-label="Linked in T3 from Home lab"');
    expect(list).not.toContain('aria-label="Linked in T3 from Studio"');
  });

  it('shows the same machines linked in T3 in the map and the list for a search', () => {
    const other = { ...linked, environmentId: 'render-box', label: 'Render box', routeHints: [] };
    const machines = [{ ...host, linkedEnvironments: [linked, other] }];
    const shown = (search: string) => ({
      map: discoveredMatches(machines, search).map(({ link }) => link.label),
      list: listMatches(machines, search).flatMap((m) => (m.linkedEnvironments ?? []).map((link) => link.label)),
    });
    // A search for the machine that reports them shows all it reports, in both.
    expect(shown('studio')).toEqual({ map: ['Build box', 'Render box'], list: ['Build box', 'Render box'] });
    expect(shown('render')).toEqual({ map: ['Render box'], list: ['Render box'] });
    expect(shown('nothing')).toEqual({ map: [], list: [] });
  });

  it('pairs this device with its own ID, and a linked machine only on the tabs that reach it', () => {
    const discovered = { link: linked, via: host };
    expect(expectedMachine(0, undefined, discovered)).toBeUndefined();
    expect(expectedMachine(1, undefined, discovered)).toBe('build-box');
    expect(expectedMachine(2, undefined, discovered)).toBe('build-box');
    expect(expectedMachine(1, host)).toBe(host.id);
    expect(expectedMachine(1)).toBeUndefined();
  });

  it('shows the server\'s message when the T3 on this computer is another profile, and nothing otherwise', () => {
    const message = 'This data folder belongs to the T3 profile dev-laptop. The T3 on this computer is a different profile.';
    const refused = render(<EnvironmentsMapView initialData={{ ...initialData,
      profile: { state: 'mismatch', boundEnvironmentId: host.id, message } }} />);
    expect(refused).toMatch(/role="alert"[^>]*data-profile-mismatch[^>]*>[^<]*This data folder belongs to the T3 profile dev-laptop/);
    expect(render(<EnvironmentsMapView initialData={initialData} />)).not.toContain('data-profile-mismatch');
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

  it('offers local history only on this device, never on another T3 reached over its loopback', () => {
    const local = { ...route, kind: 'local' as const, origin: 'http://127.0.0.1:3773' };
    const here: Machine = { ...host, id: 'env-here', name: 'Here', thisDevice: true, routes: [local], activeRoute: 'local', preferredRoute: null };
    const other: Machine = { ...here, id: 'env-other-profile', name: 'Other profile', thisDevice: false };
    const list = (machines: Machine[]) => render(<EnvironmentsMapView initialMode="list"
      initialData={{ ...initialData, environments: machines }} />);
    expect(list([here])).toContain('Use local history and CLI if offline');
    expect(list([other])).not.toContain('Use local history and CLI if offline');
  });

  it('names the loopback route after the server\'s flag, as the local history switch does', () => {
    const local = { ...route, kind: 'local' as const, origin: 'http://127.0.0.1:3773', health: 'offline' as const, latencyMs: null };
    const here: Machine = {
      ...host, id: 'env-here', name: 'Here', status: 'degraded', thisDevice: true, routes: [local], activeRoute: 'local', preferredRoute: null,
    };
    const other: Machine = { ...here, id: 'env-other-profile', name: 'Other profile', thisDevice: false };
    const list = (machines: Machine[]) => render(<EnvironmentsMapView initialMode="list"
      initialData={{ ...initialData, environments: machines }} />);
    expect(list([here])).toContain('This device · Active · offline');
    const elsewhere = list([other]);
    expect(elsewhere).toContain('Local address · Active · offline');
    expect(elsewhere).not.toMatch(/This device ·/);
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
    // Without a client ID the sign-in tab is left out, with no note that sign-in is off, and the
    // dialog opens on direct pairing instead.
    const off = render(<AddEnvironmentModal {...props} initialTab={1} connectAvailable={false} />);
    expect(off).not.toContain('sign-in is off');
    expect(off).not.toContain('Sign in with T3 Connect');
    expect(off).not.toContain('id="pair-tab-2"');
    expect(off).toContain('aria-selected="true" aria-controls="pair-panel-1"');
    expect(off).toContain('Use a code instead');
    expect(render(<AddEnvironmentModal {...props} connectAvailable={false} />)).toContain('Auto-detect');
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
  describe('a reported address and a pairing link', () => {
    afterEach(async () => {
      await unmountAll();
      vi.unstubAllGlobals();
    });
    const routeOf = (view: unknown) => findAll(view, (el) => el.props.name === 'route')[0]?.props.value;

    it('lets a pairing link read its own route instead of keeping the one another machine reported', async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      stubWindow();
      const modal = await mount(() => AddEnvironmentModal({ ...props, discovered: { link: linked, via: host } }));
      expect(routeOf(modal.view())).toBe('tailscale');
      await click(byAttr(modal.view(), 'data-env-pair-form', true));
      expect(modal.markup()).toContain('Pairing link');
      // A .local link on Tailscale is refused by the server; Automatic reads the route from the link.
      expect(routeOf(modal.view())).toBe('');
      expect(modal.markup()).toMatch(/<select name="route"><option value="" selected="">Automatic<\/option>/);
      // Back on the code form, the reported address and its route come back together.
      await click(byAttr(modal.view(), 'data-env-pair-form', true));
      expect(modal.markup()).toContain('value="https://build-box.example.ts.net"');
      expect(routeOf(modal.view())).toBe('tailscale');
    });
  });

  const askCard = (source: Partial<Source> = {}, change: object = {}) => ({
    id: '@workstation-alpha/shared/first-ask', title: 'Colours of the sh', threadTitle: 'Colours of the shop', summary: 'Choose a colour', body: 'Choose a colour',
    threadLink: 't3-thread://v2/workstation-alpha/shared', status: 'open' as const, priority: 'high' as const, askMessageId: 'second-ask', items: [],
    updatedAt: '2026-12-01T09:00:00.000Z', snoozedUntil: null, resolutionNote: null, metadata: { environment: {
      environmentId: 'workstation-alpha', threadId: 'shared', askId: 'second-ask', environmentName: 'Studio', linkOut: 'web', ...source } },
    ...change,
  }) as unknown as InboxCard;
  it('keeps stale and user-only requests out of the reply flow', () => {
    const detail = (source: Partial<Source>) => render(<EnvironmentCard onBack={() => {}} onSnapshot={() => {}} card={askCard(source)} />);
    expect(detail({})).toContain('Review reply');
    expect(detail({})).toContain('https://app.t3.codes/threads/workstation-alpha/shared');
    expect(detail({})).toContain('>Colours of the shop</h2>');
    expect(detail({ stale: true })).toContain('Out of date');
    expect(detail({ stale: true })).not.toContain('<textarea');
    expect(detail({ request: true })).not.toContain('<textarea');
    expect(detail({ signIn: true })).toContain('Manage connections');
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
