import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveWorkspaceFilter } from '@/App';
import { AutomationSettingsView } from '@/components/AutomationSettingsView';
import { toast } from '@/components/liquid-glass/glass-toast';
import { AllVenturesHidden } from '@/components/settings/AllVenturesHidden';
import { VentureVisibilitySection } from '@/components/settings/VentureVisibilitySection';
import { isValidDashboardSnapshot } from '@/lib/api';
import { computeRailBadges } from '@/lib/badges';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard, VentureVisibilityEntry } from '@/lib/types';
import { areAllVenturesHidden } from '@/lib/visibility-api';

const venture = (ventureId: string, extra: Partial<VentureVisibilityEntry>): VentureVisibilityEntry => ({
  ventureId, label: ventureId, description: null, workspaceIds: [ventureId], hidden: false,
  backgroundSyncActive: true, activeItemCount: 0, updatedAt: null, ...extra,
});
const ventures = [
  venture('alpha', { label: 'Venture Alpha', description: 'Client delivery', activeItemCount: 2 }),
  venture('Studio', { description: 'Studio: Services, Studio: Launch', workspaceIds: ['services', 'launch'] }),
];
const workspace = (id: string) => ({ id, label: id, threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] });

/** What the server sends while these ventures are hidden: their rows are already left out. */
function snapshotWith(...hiddenVentureIds: string[]): DashboardSnapshot {
  const entries = ventures.map((entry) => ({ ...entry, hidden: hiddenVentureIds.includes(entry.ventureId) }));
  const shown = entries.filter((entry) => !entry.hidden).flatMap((entry) => entry.workspaceIds);
  return {
    syncedAt: '2026-01-01T00:00:00Z', hostName: '', tailscaleUrl: '', workspaces: shown.map(workspace),
    ventureVisibility: {
      ventures: entries, hiddenVentureIds,
      hiddenWorkspaceIds: entries.filter((entry) => entry.hidden).flatMap((entry) => entry.workspaceIds),
    },
    counts: {
      needsYou: shown.length, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0,
      dueTrackerMe: 0, waitingOnOthers: 0,
      commsActionableByWorkspace: Object.fromEntries(shown.map((id) => [id, 1])),
    },
    cards: shown.map((id) => ({
      id: `card-${id}`, workspace: id, title: id, summary: '', body: '', kind: 'decision', status: 'open',
      priority: 'normal', items: [], metadata: {}, askCreatedAt: '2026-01-01T00:00:00Z',
    }) as unknown as InboxCard),
    workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [],
    recentAudit: [],
    pushStatus: {
      enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 22, end: 7 },
    },
    voiceStatus: { available: false, model: '' },
  };
}
const saved = (...hiddenVentureIds: string[]) => {
  const snapshot = snapshotWith(...hiddenVentureIds);
  return Response.json({ ok: true, ...snapshot.ventureVisibility, backgroundSyncNote: '', snapshot });
};

const http = vi.fn<typeof fetch>();
let root: Root | undefined;
let view: ReactNode;
/** Replaces the app's snapshot, as a live update from the server does. */
let receive: (next: DashboardSnapshot) => void;

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  vi.spyOn(toast, 'error').mockReturnValue('error');
});

afterEach(async () => {
  await unmount();
  http.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// As in settings-race.test.tsx: the suite runs under Node, so React owns state and effects on a
// root with no host children, and the returned elements are kept to press and to render.
async function mount(initial = snapshotWith()) {
  function App() {
    const [snapshot, setSnapshot] = useState(initial);
    receive = setSnapshot;
    view = VentureVisibilitySection({ visibility: snapshot.ventureVisibility, onSnapshot: setSnapshot });
    return null;
  }
  root = createRoot({
    nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
  } as unknown as HTMLElement);
  await act(async () => root!.render(<App />));
}

async function unmount() {
  if (root) await act(async () => root?.unmount());
  root = undefined;
}

const markup = (node = view) => renderToStaticMarkup(<FluidProvider>{node}</FluidProvider>);

type Props = Record<string, unknown> & { children?: ReactNode; onClick?: () => void };

function control(key: string, value: unknown, node: ReactNode = view): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (child.props[key] === value) return child.props;
    const found = child.props.children && control(key, value, child.props.children);
    if (found) return found;
  }
}

async function press(key: string, value: unknown = true) {
  const onClick = control(key, value)?.onClick;
  if (!onClick) throw new Error(`Unavailable control: ${key}=${value}`);
  await act(async () => onClick());
}

const toggle = (id: string) => press('data-venture-toggle', id);
const isVisible = (id: string) => control('data-venture-toggle', id)?.['aria-checked'];
const requests = () => http.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url, init?.body && JSON.parse(String(init.body))]);
const patchOf = (change: unknown) => ['PATCH', '/api/settings/ventures', change];
const reread = ['GET', '/api/snapshot', undefined];

function holdResponse() {
  let release!: (res: Response) => void;
  http.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
  return async (res: Response) => act(async () => release(res));
}

describe('venture visibility settings', () => {
  it('lists every venture with what it holds', async () => {
    await mount(snapshotWith('Studio'));
    const html = markup();
    for (const text of [
      'Venture visibility',
      'Choose which ventures appear in the app. Hidden ventures keep syncing and running in the background.',
      'Venture Alpha', 'Client delivery', '2 waiting', 'Studio: Services, Studio: Launch', '2 workspaces',
    ]) expect(html).toContain(text);
    expect(html).not.toContain('1 workspace');
    expect(html).not.toContain('0 waiting');
    expect(html.match(/Hidden · syncing in background/g)).toHaveLength(1);
    expect(control('data-venture-toggle', 'alpha')).toMatchObject({
      role: 'switch', 'aria-checked': true, 'aria-label': 'Show Venture Alpha',
    });
    expect(isVisible('Studio')).toBe(false);
  });

  it('sits in Settings above automation, whose settings may still be loading', () => {
    const settings = (snapshot: DashboardSnapshot) =>
      markup(<AutomationSettingsView snapshot={snapshot} onSnapshot={() => {}} />);
    const html = settings(snapshotWith());
    expect(html).toContain('data-venture="alpha"');
    expect(html.indexOf('Venture visibility')).toBeLessThan(html.indexOf('ci-skeleton'));
    // A server from before this setting sends no ventures.
    expect(settings({ ...snapshotWith(), ventureVisibility: undefined })).not.toContain('Venture visibility');
  });

  it('shows a choice at once and keeps it when the save succeeds', async () => {
    await mount();
    const release = holdResponse();
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(false);
    expect(markup()).toContain('Hidden · syncing in background');
    expect(control('data-venture-toggle', 'Studio')?.['aria-busy']).toBe(true);
    // A live update sent before the save must not flip the switch back.
    await act(async () => receive(snapshotWith()));
    expect(isVisible('Studio')).toBe(false);

    await release(saved('Studio'));
    expect(isVisible('Studio')).toBe(false);
    expect(control('data-venture-toggle', 'Studio')?.['aria-busy']).toBeUndefined();
    expect(requests()).toEqual([patchOf({ ventureId: 'Studio', hidden: true })]);

    http.mockResolvedValueOnce(saved());
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(true);
    expect(markup()).not.toContain('syncing in background<');
  });

  it('rolls back a rejected choice, says why and can retry it', async () => {
    await mount();
    const release = holdResponse();
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(false);
    await release(Response.json({ error: 'Unknown venture: Studio' }, { status: 400 }));
    expect(isVisible('Studio')).toBe(true);
    expect(markup()).toContain('role="alert"');
    expect(markup()).toContain('Could not hide Studio. Unknown venture: Studio');
    expect(requests()).toHaveLength(1);

    http.mockResolvedValueOnce(saved('Studio'));
    await press('data-retry-venture');
    expect(isVisible('Studio')).toBe(false);
    expect(markup()).not.toContain('role="alert"');
    expect(requests()).toEqual(Array(2).fill(patchOf({ ventureId: 'Studio', hidden: true })));
  });

  it.each([
    ['the network drops', () => http.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
    ['the server fails', () => http.mockResolvedValueOnce(Response.json({ error: 'Gateway error' }, { status: 502 }))],
    ['the answer is malformed', () => http.mockResolvedValueOnce(Response.json({ ok: true }))],
  ])('checks the server before reporting a failure when %s', async (_, fail) => {
    await mount();
    // Saved, though the answer was lost.
    fail();
    http.mockResolvedValueOnce(Response.json(snapshotWith('Studio')));
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(false);
    expect(markup()).not.toContain('role="alert"');
    // Not saved.
    fail();
    http.mockResolvedValueOnce(Response.json(snapshotWith('Studio')));
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(false);
    expect(markup()).toContain('Could not show Studio.');
    expect(requests()).toEqual([
      patchOf({ ventureId: 'Studio', hidden: true }), reread,
      patchOf({ ventureId: 'Studio', hidden: false }), reread,
    ]);
  });

  it('rolls back when the server cannot be reached at all', async () => {
    await mount();
    http.mockRejectedValue(new TypeError('Failed to fetch'));
    await toggle('alpha');
    expect(isVisible('alpha')).toBe(true);
    expect(markup()).toContain('Could not hide Venture Alpha. Failed to fetch');
  });

  it('reports a failure that arrives after leaving Settings', async () => {
    await mount();
    const release = holdResponse();
    await toggle('alpha');
    await unmount();
    await release(Response.json({ error: 'Storage is full' }, { status: 400 }));
    expect(toast.error).toHaveBeenCalledWith('Could not hide Venture Alpha. Storage is full');
  });

  it('saves each venture on its own and ignores a second press while one is saving', async () => {
    await mount();
    const releaseStudio = holdResponse();
    const releaseAlpha = holdResponse();
    await toggle('Studio');
    await toggle('Studio');
    await toggle('alpha');
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([false, false]);
    expect(requests()).toEqual([
      patchOf({ ventureId: 'Studio', hidden: true }), patchOf({ ventureId: 'alpha', hidden: true }),
    ]);
    await releaseAlpha(saved('alpha', 'Studio'));
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([false, false]);
    await releaseStudio(Response.json({ error: 'Rejected' }, { status: 400 }));
    await act(async () => receive(snapshotWith('alpha')));
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([true, false]);
  });

  it('shows all ventures with one press', async () => {
    await mount();
    expect(control('data-show-all-ventures', true)).toBeUndefined();
    await act(async () => receive(snapshotWith('alpha', 'Studio')));
    const release = holdResponse();
    await press('data-show-all-ventures');
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([true, true]);
    expect(control('data-show-all-ventures', true)).toBeUndefined();
    await release(Response.json({ error: 'Rejected' }, { status: 400 }));
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([false, false]);
    expect(markup()).toContain('Could not show all ventures. Rejected');

    http.mockResolvedValueOnce(saved());
    await press('data-show-all-ventures');
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([true, true]);
    expect(requests()).toEqual(Array(2).fill(patchOf({ hiddenVentureIds: [] })));
  });

  it('follows a change made in another tab', async () => {
    await mount();
    await act(async () => receive(snapshotWith('alpha')));
    expect(isVisible('alpha')).toBe(false);
    await act(async () => receive(snapshotWith()));
    expect(isVisible('alpha')).toBe(true);
    expect(http).not.toHaveBeenCalled();
  });
});

describe('the rest of the app', () => {
  it('falls back to every visible workspace when the selected one is hidden', () => {
    expect(resolveWorkspaceFilter('services', snapshotWith().workspaces)).toBe('services');
    expect(resolveWorkspaceFilter('services', snapshotWith('Studio').workspaces)).toBe('all');
    expect(resolveWorkspaceFilter('alpha', snapshotWith('Studio').workspaces)).toBe('alpha');
  });

  it('counts only visible ventures in the badges, and all of them again once shown', () => {
    const inbox = (snapshot: DashboardSnapshot) => computeRailBadges(snapshot, 'all').inbox.count;
    expect([snapshotWith(), snapshotWith('Studio'), snapshotWith('alpha', 'Studio')].map(inbox)).toEqual([3, 1, 0]);
  });

  it('offers the way back when every venture is hidden', () => {
    expect([snapshotWith(), snapshotWith('Studio'), snapshotWith('alpha', 'Studio')].map(areAllVenturesHidden))
      .toEqual([false, false, true]);
    expect(areAllVenturesHidden({ ...snapshotWith(), ventureVisibility: undefined })).toBe(false);
    const openSettings = vi.fn();
    const empty = AllVenturesHidden({ onOpenSettings: openSettings });
    expect(markup(empty)).toContain('All ventures are hidden');
    control('onClick', openSettings, empty)!.onClick!();
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('refuses a snapshot whose venture list is malformed', () => {
    const state = snapshotWith().ventureVisibility!;
    expect(isValidDashboardSnapshot(snapshotWith('Studio'))).toBe(true);
    expect(isValidDashboardSnapshot({ ...snapshotWith(), ventureVisibility: undefined })).toBe(true);
    for (const ventureVisibility of [
      null, [], {}, { ...state, ventures: {} }, { ...state, hiddenVentureIds: null },
      { ...state, ventures: [{ ...state.ventures[0], hidden: 'no' }] },
    ]) expect(isValidDashboardSnapshot({ ...snapshotWith(), ventureVisibility })).toBe(false);
  });
});
