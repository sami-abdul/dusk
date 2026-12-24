import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { resolveWorkspaceFilter } from '@/App';
import { AutomationSettingsView } from '@/components/AutomationSettingsView';
import { toast } from '@/components/liquid-glass/glass-toast';
import { AllContextsHidden } from '@/components/settings/AllContextsHidden';
import { ContextsSection } from '@/components/settings/ContextsSection';
import { isValidDashboardSnapshot } from '@/lib/api';
import { computeRailBadges } from '@/lib/badges';
import { allWorkspacesLabel, areAllContextsHidden } from '@/lib/contexts-api';
import { FluidProvider } from '@/lib/fluid-provider';
import type { ContextVisibilityEntry, DashboardSnapshot, InboxCard } from '@/lib/types';

const context = (contextId: string, extra: Partial<ContextVisibilityEntry>): ContextVisibilityEntry => ({
  contextId, label: contextId, description: null, workspaceIds: [contextId], hidden: false,
  backgroundSyncActive: true, activeItemCount: 0, updatedAt: null, ...extra,
});
const contexts = [
  context('alpha', { label: 'Alpha', description: 'Client delivery', activeItemCount: 2 }),
  context('Studio', { description: 'Studio: Services, Studio: Launch', workspaceIds: ['services', 'launch'] }),
];
const workspace = (id: string) => ({ id, label: id, threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] });

/** What the server sends while these contexts are hidden: their rows are already left out. */
function snapshotWith(...hiddenContextIds: string[]): DashboardSnapshot {
  const entries = contexts.map((entry) => ({ ...entry, hidden: hiddenContextIds.includes(entry.contextId) }));
  const shown = entries.filter((entry) => !entry.hidden).flatMap((entry) => entry.workspaceIds);
  return {
    syncedAt: '2026-01-01T00:00:00Z', hostName: '', tailscaleUrl: '', workspaces: shown.map(workspace),
    contextVisibility: {
      contexts: entries, hiddenContextIds,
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
const saved = (...hiddenContextIds: string[]) => {
  const snapshot = snapshotWith(...hiddenContextIds);
  return Response.json({ ok: true, ...snapshot.contextVisibility, backgroundSyncNote: '', snapshot });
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
    view = ContextsSection({ visibility: snapshot.contextVisibility, onSnapshot: setSnapshot });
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

const toggle = (id: string) => press('data-context-toggle', id);
const isVisible = (id: string) => control('data-context-toggle', id)?.['aria-checked'];
const requests = () => http.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url, init?.body && JSON.parse(String(init.body))]);
const patchOf = (change: unknown) => ['PATCH', '/api/settings/contexts', change];
const reread = ['GET', '/api/snapshot', undefined];

function holdResponse() {
  let release!: (res: Response) => void;
  http.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
  return async (res: Response) => act(async () => release(res));
}

describe('Workspaces in Settings', () => {
  it('lists each one with what it holds, and names no context', async () => {
    await mount(snapshotWith('Studio'));
    const html = markup();
    for (const text of [
      '>Workspaces</h2>',
      'Choose which ones you see. A hidden one sends no alerts, and is up to date when you show it again.',
      'Alpha', 'Client delivery', '2 waiting', 'Studio: Services, Studio: Launch', '2 workspaces',
    ]) expect(html).toContain(text);
    expect(html).not.toContain('1 workspace');
    expect(html).not.toContain('0 waiting');
    expect([html.match(/>Hidden</g), html.match(/>Shown</g)]).toMatchObject([{ length: 1 }, { length: 1 }]);
    expect(html).not.toMatch(/>[^<]*context/i);
    expect(control('data-context-toggle', 'alpha')).toMatchObject({
      role: 'switch', 'aria-checked': true, 'aria-label': 'Show Alpha',
    });
    expect(isVisible('Studio')).toBe(false);
  });

  it('sits in Settings above automation, whose settings may still be loading', () => {
    const settings = (snapshot: DashboardSnapshot) =>
      markup(<AutomationSettingsView snapshot={snapshot} onSnapshot={() => {}} />);
    const html = settings(snapshotWith());
    expect(html).toContain('data-context="alpha"');
    expect(html.indexOf('>Workspaces</h2>')).toBeLessThan(html.indexOf('ci-skeleton'));
    // A server from before this setting sends none.
    expect(settings({ ...snapshotWith(), contextVisibility: undefined })).not.toContain('>Workspaces</h2>');
  });

  it('shows a choice at once and keeps it when the save succeeds', async () => {
    await mount();
    const release = holdResponse();
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(false);
    expect(markup()).toContain('>Hidden<');
    expect(control('data-context-toggle', 'Studio')?.['aria-busy']).toBe(true);
    // A live update sent before the save must not flip the switch back.
    await act(async () => receive(snapshotWith()));
    expect(isVisible('Studio')).toBe(false);

    await release(saved('Studio'));
    expect(isVisible('Studio')).toBe(false);
    expect(control('data-context-toggle', 'Studio')?.['aria-busy']).toBeUndefined();
    expect(requests()).toEqual([patchOf({ contextId: 'Studio', hidden: true })]);

    http.mockResolvedValueOnce(saved());
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(true);
    expect(markup()).not.toContain('>Hidden<');
  });

  it('rolls back a rejected choice, says why and can retry it', async () => {
    await mount();
    const release = holdResponse();
    await toggle('Studio');
    expect(isVisible('Studio')).toBe(false);
    await release(Response.json({ error: 'It is gone.' }, { status: 400 }));
    expect(isVisible('Studio')).toBe(true);
    expect(markup()).toContain('role="alert"');
    expect(markup()).toContain('Could not hide Studio. It is gone.');
    expect(requests()).toHaveLength(1);

    http.mockResolvedValueOnce(saved('Studio'));
    await press('data-retry-context');
    expect(isVisible('Studio')).toBe(false);
    expect(markup()).not.toContain('role="alert"');
    expect(requests()).toEqual(Array(2).fill(patchOf({ contextId: 'Studio', hidden: true })));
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
      patchOf({ contextId: 'Studio', hidden: true }), reread,
      patchOf({ contextId: 'Studio', hidden: false }), reread,
    ]);
  });

  it('rolls back when the server cannot be reached at all', async () => {
    await mount();
    http.mockRejectedValue(new TypeError('Failed to fetch'));
    await toggle('alpha');
    expect(isVisible('alpha')).toBe(true);
    expect(markup()).toContain(`Could not hide Alpha. ${BRAND.name} does not answer.`);
  });

  it('reports a failure that arrives after leaving Settings', async () => {
    await mount();
    const release = holdResponse();
    await toggle('alpha');
    await unmount();
    await release(Response.json({ error: 'Storage is full' }, { status: 400 }));
    expect(toast.error).toHaveBeenCalledWith('Could not hide Alpha. Storage is full');
  });

  it('saves each context on its own and ignores a second press while one is saving', async () => {
    await mount();
    const releaseStudio = holdResponse();
    const releaseAlpha = holdResponse();
    await toggle('Studio');
    await toggle('Studio');
    await toggle('alpha');
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([false, false]);
    expect(requests()).toEqual([
      patchOf({ contextId: 'Studio', hidden: true }), patchOf({ contextId: 'alpha', hidden: true }),
    ]);
    await releaseAlpha(saved('alpha', 'Studio'));
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([false, false]);
    await releaseStudio(Response.json({ error: 'Rejected' }, { status: 400 }));
    await act(async () => receive(snapshotWith('alpha')));
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([true, false]);
  });

  it('shows all of them with one press', async () => {
    await mount();
    expect(control('data-show-all-contexts', true)).toBeUndefined();
    await act(async () => receive(snapshotWith('alpha', 'Studio')));
    expect(control('data-show-all-contexts', true)?.children).toBe('Show all workspaces');
    const release = holdResponse();
    await press('data-show-all-contexts');
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([true, true]);
    expect(control('data-show-all-contexts', true)).toBeUndefined();
    await release(Response.json({ error: 'Rejected' }, { status: 400 }));
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([false, false]);
    expect(markup()).toContain('Could not show all workspaces. Rejected');

    http.mockResolvedValueOnce(saved());
    await press('data-show-all-contexts');
    expect([isVisible('Studio'), isVisible('alpha')]).toEqual([true, true]);
    expect(requests()).toEqual(Array(2).fill(patchOf({ hiddenContextIds: [] })));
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

  it('counts only visible contexts in the badges, and all of them again once shown', () => {
    const inbox = (snapshot: DashboardSnapshot) => computeRailBadges(snapshot, 'all').inbox.count;
    expect([snapshotWith(), snapshotWith('Studio'), snapshotWith('alpha', 'Studio')].map(inbox)).toEqual([3, 1, 0]);
  });

  it('offers the way back when every context is hidden', () => {
    expect([snapshotWith(), snapshotWith('Studio'), snapshotWith('alpha', 'Studio')].map(areAllContextsHidden))
      .toEqual([false, false, true]);
    expect(areAllContextsHidden({ ...snapshotWith(), contextVisibility: undefined })).toBe(false);
    expect([null, snapshotWith(), snapshotWith('Studio'), snapshotWith('alpha', 'Studio')].map(allWorkspacesLabel))
      .toEqual(['All', 'All', 'All visible', 'None visible']);
    const openSettings = vi.fn();
    const empty = AllContextsHidden({ onOpenSettings: openSettings });
    expect(markup(empty)).toContain('All workspaces are hidden');
    control('onClick', openSettings, empty)!.onClick!();
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it('refuses a snapshot whose context list is malformed', () => {
    const state = snapshotWith().contextVisibility!;
    expect(isValidDashboardSnapshot(snapshotWith('Studio'))).toBe(true);
    expect(isValidDashboardSnapshot({ ...snapshotWith(), contextVisibility: undefined })).toBe(true);
    for (const contextVisibility of [
      null, [], {}, { ...state, contexts: {} }, { ...state, hiddenContextIds: null },
      { ...state, contexts: [{ ...state.contexts[0], hidden: 'no' }] },
    ]) expect(isValidDashboardSnapshot({ ...snapshotWith(), contextVisibility })).toBe(false);
  });
});
