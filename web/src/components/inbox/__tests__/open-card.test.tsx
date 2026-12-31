import { act, Children, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary, type ChunkErrorBoundaryProps } from '@/components/ChunkErrorBoundary';
import { changeDraft } from '@/components/decision/useDecisionDraft';
import { BackToList, InboxView } from '@/components/InboxView';
import { AlertCard } from '@/components/inbox/AlertCard';
import { CardDetail } from '@/components/inbox/CardDetail';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { NotSent } from '@/components/inbox/NotSent';
import { listPlaces } from '@/components/inbox/queue-place';
import { deleteUnsent, notSentOn, unsentOn } from '@/components/inbox/unsent';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import { api } from '@/lib/api';
import { moveCards } from '@/lib/card-moves';
import { noteSpeaking } from '@/lib/dictation';
import { clearAllScopedDrafts, scopedDraftKey, writeScopedDraft } from '@/lib/draft-store';
import { fieldOf, writeNote } from '@/lib/flow-sending';
import { watchCard } from '@/lib/still-open';
import type { CardStatus, DashboardSnapshot, InboxCard } from '@/lib/types';

// As in contexts.test.tsx: the suite runs under Node, so React owns state and effects on a root
// with no host children, and the elements the Inbox returns are kept to read and to press.

const WS = { studio: 'studio', shop: 'shop' };

/** Cards stand in the list in the order they are given: the oldest question first. */
function cards(...rows: [id: string, extra?: Partial<InboxCard>][]): InboxCard[] {
  return rows.map(([id, extra], i) => ({
    id, workspace: WS.studio, title: id, summary: `Question ${id}`, body: '', kind: 'decision', status: 'open',
    priority: 'normal', items: [], metadata: {}, threadId: `thread-${id}`, threadTitle: id,
    askCreatedAt: `2026-01-01T0${i}:00:00Z`, updatedAt: '2026-01-01T00:00:00Z', dueAt: null, ...extra,
  }) as unknown as InboxCard);
}

const snapshotOf = (list: InboxCard[], groups: string[] = Object.values(WS), hidden: string[] = []) => ({
  syncedAt: '2026-01-01T00:00:00Z',
  workspaces: groups.filter((id) => !hidden.includes(id)).map((id) => ({ id, label: id })),
  ...(hidden.length > 0 && {
    contextVisibility: {
      contexts: groups.map((id) => ({
        contextId: id, label: id, description: null, workspaceIds: [id], hidden: hidden.includes(id),
        backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
      })),
      hiddenContextIds: hidden,
      hiddenWorkspaceIds: hidden,
    },
  }),
  cards: list, trackers: [], workstreams: [], comms: [], health: [], subscriptions: [], projects: [], rules: [],
}) as unknown as DashboardSnapshot;

/** Alerts: about what the inbox runs on, and not about a thread. */
const PAIR = { metadata: { environment: { signIn: true } } } as Partial<InboxCard>;
const ALERT = { source: 'health', kind: 'auth_grant', metadata: { checkId: 'sub-auth:Gemini' } } as Partial<InboxCard>;
const PICK = { source: 'health', kind: 'connector_alert', metadata: { checkId: 'pick-tidying-plan' } } as Partial<InboxCard>;
const OFFER = { source: 'health', kind: 'connector_alert', metadata: { checkId: 'connect-machine' } } as Partial<InboxCard>;

let root: Root | undefined;
let view: ReactNode;
let page: {
  receive: (list: InboxCard[], groups?: string[], hidden?: string[]) => void;
  setWorkspace: (id: string) => void;
  jump: (cardId: string) => void;
};
let nonce = 0;

/** The part of the app around the Inbox: what is chosen, the workspace and links that open a card. */
function Page({ list, workspace: first, chosen }: { list: InboxCard[]; workspace: string; chosen: string | null }) {
  const [snapshot, setSnapshot] = useState(() => snapshotOf(list));
  const [workspace, setWorkspace] = useState(first);
  const [selectedCardId, setSelectedCardId] = useState(chosen);
  const [jumpRequest, setJumpRequest] = useState<{ cardId: string; nonce: number } | null>(null);
  page = {
    receive: (next, groups, hidden) => setSnapshot(snapshotOf(next, groups, hidden)),
    setWorkspace,
    jump: (cardId) => {
      setSelectedCardId(cardId);
      setJumpRequest({ cardId, nonce: ++nonce });
    },
  };
  view = InboxView({
    snapshot, workspaceFilter: workspace, selectedCardId, jumpRequest, paletteOpen: false,
    onJumpHandled: () => setJumpRequest(null), onSelectCard: setSelectedCardId, onJumpToCard: page.jump,
    onSnapshot: setSnapshot, onOpenHealth: () => undefined,
  });
  return null;
}

async function mount(list: InboxCard[], workspace = 'all', chosen: string | null = null) {
  root = createRoot({
    nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
  } as unknown as HTMLElement);
  await act(async () => root!.render(<Page list={list} workspace={workspace} chosen={chosen} />));
}

async function unmount() {
  if (root) await act(async () => root?.unmount());
  root = undefined;
}

/** A reload keeps the browser's session storage and nothing else. */
async function reload(list: InboxCard[], workspace = 'all') {
  await unmount();
  listPlaces.clear();
  await mount(list, workspace);
}

/** Another view and back: the app still knows the chosen card, and the lists their places. */
async function returnFromAnotherView(list: InboxCard[], workspace = 'all') {
  const chosen = queue().activeCardId;
  await unmount();
  await mount(list, workspace, chosen);
}

function find<P>(type: ((props: P) => unknown) | (new (props: P) => unknown), node: ReactNode): P | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if ((child as ReactElement).type === type) return child.props as P;
    const found = find(type, child.props.children);
    if (found) return found;
  }
  return null;
}

const queue = () => find<ComponentProps<typeof InboxQueue>>(InboxQueue, view)!;
const openCard = () => find<ComponentProps<typeof CardDetail>>(CardDetail, view)?.card.id ?? null;
const openAlert = () => find<ComponentProps<typeof AlertCard>>(AlertCard, view)?.card.id ?? null;
const press = (id: string) => act(async () => queue().onOpenCard(id));
const tab = (name: 'open' | 'later' | 'closed') => act(async () => queue().onStatusTab(name));
const receive = (list: InboxCard[]) => act(async () => page.receive(list));
const openLabel = () => find<ComponentProps<typeof CardDetail>>(CardDetail, view)?.workspaceLabel ?? null;
/** The list as the server sends it once the thread of these cards is in the other group. */
const move = (list: InboxCard[], ...ids: string[]) => list.map((card) => (ids.includes(card.id) ? { ...card, groupId: WS.shop } : card));
/** The list as the server sends it once these cards have another status. */
const change = (list: InboxCard[], status: CardStatus, ...ids: string[]) =>
  list.map((card) => (ids.includes(card.id) ? { ...card, status } : card));

let large = true;

beforeEach(() => {
  large = true;
  const entries = new Map<string, string>();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    sessionStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
      removeItem: (key: string) => void entries.delete(key),
    },
    // A window is either wide or a phone, never both.
    matchMedia: (query: string) => ({ matches: query === PHONE_QUERY ? !large : large, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {}, setInterval, clearInterval,
  });
  // On a phone the open card takes the focus from the row that was pressed
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('document', { activeElement: null });
});

afterEach(async () => {
  await unmount();
  listPlaces.clear();
  clearAllScopedDrafts();
  vi.unstubAllGlobals();
});

describe('which card opens', () => {
  const five = cards(['a'], ['b'], ['c'], ['d'], ['e']);

  it('opens the next card in the list when the open one is done, and the one above when it was the last', async () => {
    await mount(five);
    expect(openCard()).toBe('a');
    await press('c');
    await receive(change(five, 'done', 'c'));
    expect(openCard()).toBe('d');
    // The next one leaves together with the open one.
    await receive(change(five, 'done', 'c', 'd'));
    expect(openCard()).toBe('e');
    await receive(change(five, 'done', 'c', 'd', 'e'));
    expect(openCard()).toBe('b');
    expect(queue().activeCardId).toBe('b');
  });

  it('opens the card that replaces the open one, not its neighbour', async () => {
    const ask = { threadId: 'thread-sign-in', summary: 'Sign in to the Northwind photo storage' };
    const list = cards(['a'], ['old', ask], ['c']);
    await mount(list);
    await press('old');
    await receive([...change(list, 'done', 'old'), ...cards(['new', ask])]);
    expect(openCard()).toBe('new');
  });

  it("opens the agent's report on a failed run in place of the card the run had before it", async () => {
    const run = (id: string, runId?: string) =>
      cards(['a'], [id, { threadId: 'import', kind: 'failed_run', metadata: { environment: { runId } } }], ['c']);
    await mount(run('import/failed:run-2'));
    await press('import/failed:run-2');
    await receive(run('import/report', 'run-2'));
    expect(queue().activeCardId).toBe('import/report');
  });

  it('leaves Flow questions out of Select all', async () => {
    await mount(cards(['a'], ['flow', { metadata: { flowAsk: 'shop' } }], ['b']));
    expect(queue().cards.map(card => card.id)).toContain('flow');
    await act(async () => queue().onToggleSelectMode());
    expect(queue().cards.map(card => card.id)).toEqual(['a', 'b']);
  });

  it('keeps an alert open while others are being ticked, and out of what can be ticked', async () => {
    const machine = { metadata: { environment: {} } };
    await mount(cards(['a'], ['m', machine], ['pair', PAIR], ['alert', ALERT], ['pick', PICK]));
    for (const id of ['pair', 'alert']) {
      await press(id);
      await act(async () => queue().onToggleSelectMode());
      expect(queue().cards.map((card) => card.id)).toEqual(['a', 'm', 'pick']);
      expect([queue().activeCardId, openAlert()]).toEqual([id, id]);
      await act(async () => queue().onToggleSelectMode());
      expect(queue().activeCardId).toBe(id);
    }
  });

  it('shows an alert as one, with no group, and every other card as before', async () => {
    await mount(cards(['a'], ['pair', PAIR], ['alert', ALERT], ['pick', PICK]));
    expect([openCard(), openAlert()]).toEqual(['a', null]);
    for (const id of ['pair', 'alert', 'pick']) {
      await press(id);
      expect([openCard(), openAlert()]).toEqual([null, id]);
    }
    expect(queue().cards.map((card) => queue().workspaceLabelFor!(card))).toEqual(['studio', null, null, null]);
  });

  it('keeps the open card in every tab and every workspace', async () => {
    const list = cards(
      ['a'], ['b'], ['c', { workspace: WS.shop }], ['d', { workspace: WS.shop }],
      ['x', { status: 'done' }], ['y', { status: 'done' }]
    );
    await mount(list);
    await press('b');
    await tab('closed');
    expect(openCard()).toBe('x');
    await press('y');
    await tab('open');
    expect(openCard()).toBe('b');
    await tab('closed');
    expect(openCard()).toBe('y');

    await tab('open');
    await act(async () => page.setWorkspace(WS.shop));
    expect(openCard()).toBe('c');
    await press('d');
    await act(async () => page.setWorkspace(WS.studio));
    await press('a');
    await act(async () => page.setWorkspace(WS.shop));
    expect(openCard()).toBe('d');
    // The list of all workspaces holds that card too, and still opens its own.
    await act(async () => page.setWorkspace('all'));
    expect(openCard()).toBe('b');
  });

  it.each([['a card', 'b', openCard], ['an alert', 'alert', openAlert]])('leaves the list on the page when %s cannot be drawn, and on a phone the way back to it', async (_what, id, open) => {
    large = false;
    await mount([...five, ...cards(['alert', ALERT])]);
    await press(id);
    expect([open(), queue().covered]).toEqual([id, true]);
    const around = find<ChunkErrorBoundaryProps>(ChunkErrorBoundary, view)!;
    const boundary = new ChunkErrorBoundary(around);
    Object.assign(boundary.state, ChunkErrorBoundary.getDerivedStateFromError(new RangeError('Invalid time value')));
    const instead = boundary.render();
    expect(renderToStaticMarkup(instead)).toContain('Could not open this card');
    const back = find<{ onBack: () => void }>(BackToList, instead)!;
    await act(async () => back.onBack());
    expect(queue().covered).toBe(false);
  });

  it('stays in Open when the open card was done while another view was on the screen', async () => {
    await mount(five);
    await press('b');
    await returnFromAnotherView(change(five, 'done', 'b'));
    expect([queue().statusTab, openCard()]).toEqual(['open', 'c']);
  });

  it('keeps the open card of a workspace that was changed in another view', async () => {
    const list = cards(['a'], ['b'], ['c', { workspace: WS.shop }], ['d', { workspace: WS.shop }]);
    await mount(list);
    await press('b');
    await returnFromAnotherView(list, WS.shop);
    expect(openCard()).toBe('c');
    await press('d');
    await returnFromAnotherView(list);
    expect(openCard()).toBe('b');
  });

  it('has the card that returns first at the top of Later, and the one closed last at the top of Closed', async () => {
    const back = (snoozedUntil: string | null): Partial<InboxCard> => ({ status: 'snoozed', snoozedUntil });
    const closed = (status: CardStatus, resolvedAt: string | null, updatedAt: string): Partial<InboxCard> => ({ status, resolvedAt, updatedAt });
    await mount(cards(
      ['tomorrow', back('2026-01-02T09:00:00.000Z')], ['no time', back(null)], ['tonight', back('2026-01-01T19:00:00.000Z')],
      // It was closed first, and the server has written it anew since.
      ['first', closed('done', '2026-01-01T06:00:00.000Z', '2026-01-01T09:00:00.000Z')],
      ['last', closed('hidden', '2026-01-01T08:00:00.000Z', '2026-01-01T08:00:00.000Z')],
      ['between', closed('done', null, '2026-01-01T07:00:00.000Z')]
    ));
    const shown = () => queue().cards.map((card) => card.id);
    await tab('later');
    expect(shown()).toEqual(['tonight', 'tomorrow', 'no time']);
    await tab('closed');
    expect(shown()).toEqual(['last', 'between', 'first']);
  });

  it('stays open when its thread goes to another group, names that one, and is followed by the next in the list', async () => {
    const list = cards(['a'], ['b'], ['c'], ['z', { workspace: WS.shop }]);
    await mount(list, WS.studio);
    await press('b');
    expect(openLabel()).toBeNull();
    await receive(move(list, 'b'));
    expect([openCard(), openLabel(), queue().cards.map(({ id }) => id)]).toEqual(['b', 'shop', ['a', 'c']]);
    await receive(change(move(list, 'b'), 'done', 'b'));
    expect(openCard()).toBe('c');

    // Nobody looks at it in another view, and a filter that the person changes leaves it.
    await receive(move(list, 'c'));
    expect(openCard()).toBe('c');
    await act(async () => page.setWorkspace(WS.shop));
    await act(async () => page.setWorkspace(WS.studio));
    expect(openCard()).toBe('a');
    await receive(move(list, 'a', 'c'));
    await returnFromAnotherView(move(list, 'a', 'c'), WS.studio);
    expect(openCard()).toBe('b');
  });

  it('stays open when the filter goes where its group went', async () => {
    const list = cards(['a'], ['b'], ['z', { workspace: WS.shop }]);
    await mount(list);
    await act(async () => page.setWorkspace(WS.studio));
    await press('b');
    // Another window hides the other group. With one left there is no filter any more.
    await act(async () => {
      page.receive(list.slice(0, 2), [WS.studio]);
      page.setWorkspace('all');
    });
    expect(openCard()).toBe('b');
  });

  it('leaves the open card alone while a filter is typed, and goes to the next hit when it is done', async () => {
    const list = cards(['a'], ['b', { title: 'photos' }], ['c'], ['d', { title: 'photos' }]);
    await mount(list);
    await act(async () => queue().onQuery('photos'));
    expect(queue().cards.map((card) => card.id)).toEqual(['b', 'd']);
    expect(openCard()).toBe('a');
    await press('b');
    await receive(change(list, 'done', 'b'));
    expect(openCard()).toBe('d');
  });
});

describe('a card that comes back to Open', () => {
  const list = cards(['a'], ['b'], ['x', { status: 'done' }], ['y', { status: 'done' }]);

  it('takes the list along when it is on the screen', async () => {
    await mount(list);
    await tab('closed');
    await press('y');
    await receive(change(list, 'open', 'y'));
    expect(queue().statusTab).toBe('open');
    expect(openCard()).toBe('y');
  });

  it('leaves the list where it is while cards are being ticked', async () => {
    await mount(list);
    await tab('closed');
    await act(async () => queue().onToggleSelectMode());
    await act(async () => queue().onToggleSelected('y'));
    await receive(change(list, 'open', 'x'));
    expect([queue().statusTab, queue().selectMode, queue().selectedCount]).toEqual(['closed', true, 1]);
  });

  it('leaves a phone that shows the list where it is', async () => {
    large = false;
    await mount(list);
    await tab('closed');
    await receive(change(list, 'open', 'x'));
    expect(queue().statusTab).toBe('closed');
    expect(openCard()).toBe('y');
  });
});

describe('ticked cards', () => {
  it('stay ticked when somebody goes back before they are saved, so that a failed save can be tried again', async () => {
    const entries: unknown[] = [null];
    let heard: (event: object) => void = () => undefined;
    Object.assign(window, {
      history: { get state() { return entries.at(-1); }, pushState: (state: unknown) => void entries.push(state), go: () => undefined },
      addEventListener: (name: string, listener: typeof heard) => { if (name === 'popstate') heard = listener; },
    });
    const back = () => act(async () => { entries.pop(); heard({}); });
    let refuse: (error: Error) => void = () => undefined;
    const save = vi.spyOn(api, 'batchSetCardStatus').mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
    const failed = vi.spyOn(toast, 'error').mockReturnValue('failed');
    await mount(cards(['a'], ['b']));
    await act(async () => queue().onToggleSelectMode());
    for (const id of ['a', 'b']) await act(async () => queue().onToggleSelected(id));
    await act(async () => queue().onBatch('done'));
    await back();
    await act(async () => refuse(new Error('Nobody answered')));
    expect([queue().selectMode, queue().selectedCount]).toEqual([true, 2]);
    await back();
    expect([queue().selectMode, queue().selectedCount]).toEqual([false, 0]);
    save.mockRestore();
    failed.mockRestore();
  });
});

describe('an alert that closes by itself', () => {
  const list = cards(['a'], ['alert', { ...ALERT, title: 'Sign in to Gemini again' }], ['pair', { ...PAIR, title: 'Connect Studio again' }], ['b']);
  const gone = (id: string) => list.map((card) => (card.id === id ? { ...card, status: 'done' as const, resolutionNote: 'recovered_automatically' } : card));
  const listen = () => vi.spyOn(toast, 'success').mockReturnValue('closed');
  let told: ReturnType<typeof listen>;
  const closed = () => told.mock.calls.map(([title, options]) => [title, options?.description]);
  beforeEach(() => { told = listen(); });
  afterEach(() => told.mockRestore());

  it('says so when it was on the screen, since another card now stands there', async () => {
    await mount(list);
    await press('alert');
    await receive(gone('alert'));
    expect(queue().activeCardId).toBe('pair');
    // The card of a machine is not kept once the machine is connected again.
    await receive(gone('alert').filter((card) => card.id !== 'pair'));
    expect(closed()).toEqual([
      ['Card closed, its cause is gone', '“Sign in to Gemini again”'],
      ['Card closed, its cause is gone', '“Connect Studio again”'],
    ]);
  });

  it('says of a machine that it is connected, and what comes now', async () => {
    const machines = cards(['studio', { ...OFFER, sender: 'Studio' }], ['attic', { ...OFFER, title: 'Attic can be connected' }]);
    const now = (notes: Record<string, string>) => machines.map((card) =>
      (notes[card.id] ? { ...card, status: 'done' as const, resolutionNote: notes[card.id] } : card));
    await mount(machines);
    await press('studio');
    await receive(now({ studio: 'machine_connected' }));
    expect(openAlert()).toBe('attic');
    await receive(now({ studio: 'machine_connected', attic: 'no_longer_linked' }));
    expect(closed()).toEqual([
      ['Studio is connected', 'Its threads come into this inbox now.'],
      ['Card closed, its cause is gone', '“Attic can be connected”'],
    ]);
  });

  it('says so too when it was put off, and nothing when the person left it, closed it or did not see it', async () => {
    const later = change(list, 'snoozed', 'alert');
    await mount(later);
    await tab('later');
    expect(openAlert()).toBe('alert');
    await receive(gone('alert'));
    expect(told).toHaveBeenCalledTimes(1);

    await unmount();
    listPlaces.clear();
    told.mockClear();
    await mount(list);
    await press('alert');
    await press('a');
    await receive(gone('alert'));
    await press('pair');
    await receive(change(gone('alert'), 'done', 'pair'));
    await tab('closed');
    await press('alert');
    expect(openAlert()).toBe('alert');
    await tab('open');
    expect(told).not.toHaveBeenCalled();
  });

  it('says nothing on a phone that shows the list', async () => {
    large = false;
    await mount(change(list, 'done', 'a'));
    expect(queue().activeCardId).toBe('alert');
    await receive(gone('alert'));
    expect(told).not.toHaveBeenCalled();
  });
});

describe('a reload', () => {
  const list = cards(['a'], ['b'], ['c'], ['x', { status: 'snoozed' }], ['y', { status: 'snoozed' }]);

  it('comes back to the open card and its tab', async () => {
    await mount(list);
    await press('b');
    await reload(list);
    expect(openCard()).toBe('b');
    await tab('later');
    await press('y');
    await reload(list);
    expect(queue().statusTab).toBe('later');
    expect(openCard()).toBe('y');
    // The card brought back is a start, not a choice that holds: another tab opens its own card.
    await press('x');
    await tab('open');
    await tab('later');
    expect(openCard()).toBe('x');
  });

  it('comes back to the list, not to a card, on a phone that showed the list', async () => {
    large = false;
    await mount(list);
    await tab('later');
    await reload(list);
    expect(queue().statusTab).toBe('later');
    expect(queue().covered).toBe(false);
    await press('y');
    await reload(list);
    expect(queue().covered).toBe(true);
    expect(openCard()).toBe('y');
  });

  it('comes back to the list on a phone when the card is not in the workspace', async () => {
    large = false;
    const both = cards(['a'], ['b', { workspace: WS.shop }]);
    await mount(both);
    await press('b');
    await reload(both, WS.studio);
    expect([queue().covered, queue().activeCardId]).toEqual([false, 'a']);
  });

  it('stays in Open when the card was closed elsewhere, and follows a card that came back to Open', async () => {
    large = false;
    await mount(list);
    await press('b');
    await reload(change(list, 'done', 'b'));
    expect([queue().statusTab, queue().covered]).toEqual(['open', false]);
    await tab('later');
    await press('y');
    await reload(change(list, 'open', 'y'));
    expect([queue().statusTab, openCard(), queue().covered]).toEqual(['open', 'y', true]);
  });
});

describe('a link that opens a card', () => {
  const list = cards(['a'], ['b', { title: 'photos' }], ['x', { status: 'snoozed' }]);

  it('goes to the tab of the card, and clears a filter only when it hides the card', async () => {
    await mount(list);
    await act(async () => queue().onQuery('photos'));
    await act(async () => page.jump('b'));
    expect([openCard(), queue().query]).toEqual(['b', 'photos']);
    await act(async () => page.jump('x'));
    expect([openCard(), queue().query, queue().statusTab]).toEqual(['x', '', 'later']);
    await act(async () => page.jump('a'));
    expect([openCard(), queue().statusTab]).toEqual(['a', 'open']);
  });

  it('leads from a closed card to the newer question of its thread, past a filter', async () => {
    const list = cards(['first', { threadId: 'labels', status: 'done' }], ['second', { threadId: 'labels' }], ['other']);
    await mount(list);
    await tab('closed');
    await act(async () => queue().onQuery('first'));
    expect(openCard()).toBe('first');
    await act(async () => find<ComponentProps<typeof CardDetail>>(CardDetail, view)!.onOpenCard!('second'));
    expect([openCard(), queue().statusTab, queue().query]).toEqual(['second', 'open', '']);
  });

  it('leads from a card that is gone to the Open tab', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('gone');
    await mount(list);
    await tab('later');
    await act(async () => page.jump('gone'));
    warning.mockRestore();
    expect(openCard()).toBeNull();
    const button = find<ComponentProps<typeof Button>>(Button, view)!;
    await act(async () => (button.onClick as () => void)());
    expect([queue().statusTab, openCard()]).toEqual(['open', 'a']);
  });
});

describe('a card that closes with something written for it', () => {
  const five = cards(['a'], ['b'], ['c'], ['d'], ['e']);
  /** The next question of the thread of `c`, and the list as it is when that one took its place. */
  const [next] = cards(['next', { threadId: 'thread-c', askCreatedAt: '2026-01-01T09:00:00Z' }]);
  const asked = [...five.map((card) => (card.id === 'c' ? { ...card, status: 'done' as const, resolutionNote: 'superseded_in_t3', resolvedAt: '2026-01-01T09:00:00Z' } : card)), next];
  const closed = (id: string, resolutionNote = 'answered_in_t3', list = five) =>
    list.map((card) => (card.id === id ? { ...card, status: 'done' as const, resolutionNote } : card));
  const write = (id: string, note: string) => act(async () => changeDraft(five.find((card) => card.id === id)!, (now) => ({ ...now, note })));
  const textOf = (id: string) => unsentOn(id)?.text ?? null;
  const came = () => find<ComponentProps<typeof CardDetail>>(CardDetail, view)!.came;
  const notSent = () => {
    const above = queue().above;
    return isValidElement<ComponentProps<typeof NotSent>>(above) && above.type === NotSent ? above.props : null;
  };

  it('stays on the screen, and the next one opens once the person goes on', async () => {
    await mount(five);
    await press('c');
    await write('c', 'Blue');
    await receive(closed('c'));
    expect([openCard(), queue().statusTab, queue().cards.map(({ id }) => id), notSent()!.openCardId]).toEqual(['c', 'open', ['a', 'b', 'd', 'e'], 'c']);
    // Not under a person who is about to read what became of it, also when the text is gone.
    await act(async () => void deleteUnsent('c'));
    await receive(closed('c'));
    expect(openCard()).toBe('c');
    await press('d');
    expect(openCard()).toBe('d');
    await receive(closed('d', 'answered_in_t3', closed('c')));
    expect(openCard()).toBe('e');
  });

  it('stays there also when it is over where it came from, with nothing of it under "Not sent"', async () => {
    await mount(five);
    await press('c');
    await write('c', 'Defer this');
    await receive(closed('c', 'cleared_at_source'));
    const { cards, scope } = notSent()!;
    expect([openCard(), textOf('c'), notSentOn(cards, scope)]).toEqual(['c', 'Defer this', []]);
    await press('d');
    expect([openCard(), textOf('c'), notSentOn(cards, scope)]).toEqual(['d', 'Defer this', []]);
    // The review is asked for anew.
    await receive(five);
    await press('c');
    expect([openCard(), textOf('c')]).toEqual(['c', 'Defer this']);
  });

  it('does not stay on a phone that shows the list, in another tab, or when the person closed it', async () => {
    large = false;
    await mount(five);
    await write('a', 'Blue');
    await receive(closed('a'));
    expect(openCard()).toBe('b');
    await unmount();
    listPlaces.clear();

    large = true;
    await mount(five);
    await press('c');
    await write('c', 'Blue');
    const save = vi.spyOn(api, 'setCardStatus').mockResolvedValue({ snapshot: snapshotOf(closed('c', 'marked_done_in_inbox')) } as never);
    await act(async () => moveCards([five[2]], 'done', { show: (snapshot) => page.receive(snapshot.cards) }));
    expect([openCard(), came(), textOf('c')]).toEqual(['d', null, 'Blue']);
    save.mockRestore();
  });

  it('goes to the next ask of its thread with what was written, and the page goes along', async () => {
    await mount(five);
    await press('c');
    await write('c', 'Blue');
    await receive(asked);
    expect([openCard(), came(), textOf('c'), textOf('next')]).toEqual(['next', 'along', null, 'Blue']);
    // It stays the card that came along, whatever else changes.
    await receive(closed('a', 'answered_in_t3', asked));
    expect([openCard(), came()]).toEqual(['next', 'along']);
    await press('b');
    await press('next');
    expect(came()).toBeNull();
  });

  it('is followed by the next ask of its thread also when nothing was written', async () => {
    await mount(five);
    await press('c');
    await receive(asked);
    expect([openCard(), came()]).toEqual(['next', 'along']);
  });

  it('tells the card that comes instead that nobody opened it, unless the person answered', async () => {
    await mount(five);
    await press('b');
    expect(came()).toBeNull();
    await receive(closed('b'));
    expect([openCard(), came()]).toEqual(['c', 'instead']);
    await press('d');
    await receive(closed('d', 'answered_in_dusk', closed('b')));
    expect([openCard(), came()]).toEqual(['e', null]);
  });

  it.each<[string, 'instead' | null]>([
    // What the person wrote, or chose, is the note of the card then.
    ['Yes, go with blue.', null], ['default: Blue', null], ['all_decisions_answered', null], ['marked_done_in_inbox', null],
    ['answered_in_t3', 'instead'], ['pr_merged', 'instead'], ['suppressed_by_rule', 'instead'],
    ['agent_wrote: The branch is merged.', 'instead'],
  ])('knows the end "%s" as the person\'s own or not', async (note, how) => {
    await mount(five);
    await press('b');
    await receive(closed('b', note));
    expect([openCard(), came()]).toEqual(['c', how]);
  });

  it('waits for the words of somebody who speaks, and then goes along', async () => {
    await mount(five);
    await press('c');
    await write('c', 'Blue');
    let arrived!: () => void;
    await act(async () => { arrived = noteSpeaking('c'); });
    await receive(asked);
    expect([openCard(), textOf('c')]).toEqual(['c', 'Blue']);
    await act(async () => arrived());
    expect([openCard(), textOf('c'), textOf('next')]).toEqual(['next', null, 'Blue']);
  });

  it('stays with a changed draft for somebody else, which has no place on the next card', async () => {
    const withDraft = (list: InboxCard[]) =>
      list.map((one) => (one.id === 'c' ? { ...one, kind: 'outbound_draft' as const, metadata: { draftBody: 'Hi Alex' } } : one));
    await mount(withDraft(five));
    await press('c');
    await act(async () => writeScopedDraft(scopedDraftKey(WS.studio, 'card-draft', 'c'), 'Dear Alex', ''));
    await receive(withDraft(asked));
    expect(openCard()).toBe('c');
    // A record that matches the original draft, or sits on a non-draft card, does not pin a closed card.
    await unmount();
    clearAllScopedDrafts();
    await mount(withDraft(five));
    await press('c');
    await act(async () => writeScopedDraft(scopedDraftKey(WS.studio, 'card-draft', 'c'), 'Hi Alex', 'old-hash'));
    await receive(withDraft(asked));
    expect(openCard()).toBe('next');
  });

  it('opens from "Not sent" in the Open tab, and is an open card again once it is reopened', async () => {
    await mount(five);
    await write('c', 'Blue');
    await receive(closed('c'));
    expect(openCard()).toBe('a');
    await act(async () => notSent()!.onOpen('c'));
    expect([openCard(), queue().statusTab, notSent()!.openCardId, came()]).toEqual(['c', 'open', 'c', null]);
    await receive(closed('a', 'answered_in_t3', closed('c')));
    expect(openCard()).toBe('c');
    await receive(five);
    expect([openCard(), queue().activeCardId, textOf('c')]).toEqual(['c', 'c', 'Blue']);
  });

  it('is named in the notice when the person puts several away', async () => {
    const save = vi.spyOn(api, 'batchSetCardStatus').mockResolvedValue({ snapshot: snapshotOf(closed('b', 'batch_done_in_inbox', closed('a', 'batch_done_in_inbox'))), previousStates: [{ id: 'a' }, { id: 'b' }] } as never);
    await mount(five);
    await write('b', 'Blue');
    const move = async (to: CardStatus) => {
      await act(async () => queue().onToggleSelectMode());
      for (const id of ['a', 'b']) await act(async () => queue().onToggleSelected(id));
      await act(async () => queue().onBatch(to));
      return toast.toasts()[0].description;
    };
    expect(await move('done')).toBe('What you wrote is kept under “Not sent”.');
    await receive(five);
    // One that is put off keeps it in its box.
    expect(await move('snoozed')).toBeUndefined();
    save.mockRestore();
  });

  it('knows on a phone when a card is on the screen in place of the list', async () => {
    large = false;
    await mount(five);
    expect(notSent()!.covered).toBe(false);
    await press('b');
    expect(notSent()!.covered).toBe(true);
    // A wide window has room for both.
    await unmount();
    large = true;
    await mount(five);
    expect([openCard(), notSent()!.covered]).toEqual(['b', false]);
  });

  it('is listed by the filters of the list, and not while cards are ticked, in another tab, or in a hidden group', async () => {
    const list = [...closed('c'), ...cards(['z', { workspace: WS.shop, status: 'done' }])];
    await mount(list);
    const [c, z] = ['c', 'z'].map((id) => list.find((card) => card.id === id));
    const shows = (card: InboxCard | undefined, text = 'Blue, please', group: string | null = WS.studio) =>
      notSent()!.shows(card, { id: card?.id ?? 'gone', group, title: 'Banner', text, files: [], mayHaveArrived: false });
    expect([c, z, undefined].map((card) => shows(card))).toEqual([true, true, true]);
    expect(shows(undefined, 'Blue, please', null)).toBe(true);
    await act(async () => queue().onQuery('blue'));
    expect([shows(c), shows(c, 'Green'), shows(undefined, 'Green')]).toEqual([true, false, false]);
    await act(async () => queue().onQuery(''));
    await act(async () => page.setWorkspace(WS.studio));
    // Under a group filter, gone cards only appear for that group (never another group or legacy groupless entries).
    expect([
      shows(c),
      shows(z),
      shows(undefined, 'Blue, please', WS.studio),
      shows(undefined, 'Blue, please', WS.shop),
      shows(undefined, 'Blue, please', null),
    ]).toEqual([true, false, true, false, false]);
    // While any group is hidden, closed cards of the page still show, while one that is gone may have stood in the hidden one.
    await act(async () => page.setWorkspace('all'));
    await act(async () => page.receive(closed('c'), Object.values(WS), [WS.shop]));
    expect([
      shows(c),
      shows(undefined, 'Blue, please', WS.studio),
      shows(undefined, 'Blue, please', WS.shop),
      shows(undefined, 'Blue, please', null),
    ]).toEqual([true, false, false, false]);
    await act(async () => queue().onToggleSelectMode());
    expect(notSent()).toBeNull();
    await act(async () => queue().onToggleSelectMode());
    await tab('closed');
    expect(notSent()).toBeNull();
  });

  it('keeps the active tab and search filter when a card closes for a newer ask outside them', async () => {
    const snoozed = cards(
      ['s1', { status: 'snoozed', threadId: 'thread-s1', snoozedUntil: '2026-01-01T10:00:00Z' }],
      ['s2', { status: 'snoozed', threadId: 'thread-s2', snoozedUntil: '2026-01-01T11:00:00Z' }]
    );
    const newer = cards(['s1-new', { threadId: 'thread-s1', askCreatedAt: '2026-01-01T09:00:00Z' }])[0];
    await mount(snoozed);
    await tab('later');
    expect([openCard(), queue().statusTab]).toEqual(['s1', 'later']);
    await receive([
      { ...snoozed[0], status: 'done', resolutionNote: 'superseded_in_t3', resolvedAt: '2026-01-01T09:00:00Z' },
      snoozed[1],
      newer,
    ]);
    expect([openCard(), queue().statusTab]).toEqual(['s2', 'later']);
    // Same on Open when a search query excludes the newer ask.
    await unmount();
    const openList = cards(
      ['a', { summary: 'Invoice alpha', threadId: 'thread-a' }],
      ['b', { summary: 'Invoice beta', threadId: 'thread-b' }]
    );
    const nonMatching = cards(['a-new', { summary: 'Logo choice', threadId: 'thread-a', askCreatedAt: '2026-01-01T09:00:00Z' }])[0];
    await mount(openList);
    await tab('open');
    await act(async () => queue().onQuery('invoice'));
    expect(openCard()).toBe('a');
    await receive([
      { ...openList[0], status: 'done', resolutionNote: 'superseded_in_t3', resolvedAt: '2026-01-01T09:00:00Z' },
      openList[1],
      nonMatching,
    ]);
    expect(openCard()).toBe('b');
  });

  it('keeps the first card open while the list fills up until the person picks one', async () => {
    const [first, second, urgent] = cards(
      ['first', { askCreatedAt: '2026-01-01T01:00:00Z' }],
      ['second', { askCreatedAt: '2026-01-01T02:00:00Z' }],
      ['urgent', { priority: 'urgent', askCreatedAt: '2026-01-01T03:00:00Z' }]
    );
    await mount([second]);
    expect(openCard()).toBe('second');
    // Before the person has picked any card, a higher-ranked card arriving moves to the top and opens.
    await receive([first, second]);
    expect(openCard()).toBe('first');
    // Once the person chooses a card, a newer urgent card arriving at the top leaves their choice open.
    await press('second');
    expect(openCard()).toBe('second');
    await receive([urgent, first, second]);
    expect(openCard()).toBe('second');
  });

  it('locks the first card once the person types in it or interacts with it, keeping close, move and follow-up flows intact', async () => {
    const [first, second] = cards(
      ['first', { askCreatedAt: '2026-01-01T01:00:00Z' }],
      ['second', { threadId: 'thread-second', askCreatedAt: '2026-01-01T02:00:00Z' }]
    );
    const [next] = cards(['next', { threadId: 'thread-second', askCreatedAt: '2026-01-01T09:00:00Z' }]);

    // Case A: typing into the untouched first card keeps it open when a higher-ranked card arrives.
    await mount([second]);
    expect(openCard()).toBe('second');
    await act(async () => changeDraft(second, (now) => ({ ...now, note: 'Blue' })));
    await receive([first, second]);
    expect(openCard()).toBe('second');

    // Case B1: closing that card while typed keeps it open with unsent text.
    await receive([first, { ...second, status: 'done', resolutionNote: 'answered_in_t3' }]);
    expect(openCard()).toBe('second');

    // Case B2: superseding that fresh-load card with a follow-up ask carries the text along even when another card sits first.
    await unmount();
    listPlaces.clear();
    clearAllScopedDrafts();
    await mount([second]);
    await act(async () => changeDraft(second, (now) => ({ ...now, note: 'Green' })));
    await receive([first, { ...second, status: 'done', resolutionNote: 'superseded_in_t3', resolvedAt: '2026-01-01T09:00:00Z' }, next]);
    expect([openCard(), find<ComponentProps<typeof CardDetail>>(CardDetail, view)!.came]).toEqual(['next', 'along']);

    // Case A2: interacting with the card via onInteract pins it against new arrivals and group moves.
    await unmount();
    listPlaces.clear();
    clearAllScopedDrafts();
    await mount([second], WS.studio);
    await act(async () => find<ComponentProps<typeof CardDetail>>(CardDetail, view)!.onInteract?.());
    await receive([first, second]);
    expect(openCard()).toBe('second');
    await receive([first, { ...second, groupId: WS.shop }]);
    expect(openCard()).toBe('second');
  });
});

describe('a card with questions for several days', () => {
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const asks = (text: string, on?: string) => ({
    ask: text, defaultAction: '', reversible: false, deadlinePkt: null,
    ...(on && { needed: { day: on, at: null, is: 'by', quote: on, messageId: 'm', saidBy: 'agent' } }),
  }) as unknown as InboxCard['items'][number];
  const [soon, late] = [day(10), day(20)];
  const two = [asks('Which colour?'), asks('Which size?'), asks('Print it?', soon), asks('Post it?', late)];
  const answers = (by: Record<number, object>) => ({ answeredDecisions: { askMessageId: 'ask', items: Object.fromEntries(
    Object.entries(by).map(([place, more]) => [place, { choice: 'override', text: 'yes', answeredAt: '2026-01-01T09:00:00Z', ...more }])) } });
  const poster = (extra: Partial<InboxCard> = {}): InboxCard[] =>
    cards(['a'], ['poster', { askMessageId: 'ask', items: two, ...extra }], ['z']);
  const keys = () => queue().cards.map((row) => (row.part ? `${row.id}~${row.part.first}` : row.id));
  const detail = () => find<ComponentProps<typeof CardDetail>>(CardDetail, view)!;
  const openRow = () => queue().activeCardId;
  /** Changes with each new start of the open card. */
  const startOf = (node: ReactNode): string | null => {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<{ children?: ReactNode }>(child)) continue;
      const found = child.type === ChunkErrorBoundary ? child.key : startOf(child.props.children);
      if (found) return found;
    }
    return null;
  };
  const mounted = () => startOf(view);

  it('has a row under each day, which the heading counts, and one tick for all of them', async () => {
    await mount(poster());
    expect(keys()).toEqual(['a', 'poster~0', 'z', 'poster~2', 'poster~3']);
    expect(queue().sections!.map(({ id, cards }) => [id, cards.length])).toEqual([['today', 3], [`day:${soon}`, 1], [expect.any(String), 1]]);
    await act(async () => queue().onToggleSelectMode());
    await act(async () => queue().onToggleSelected('poster'));
    expect(queue().selectedCount).toBe(1);
  });

  it('says in the notice of a ticked card that its questions for other days went along', async () => {
    const save = vi.spyOn(api, 'batchSetCardStatus').mockResolvedValue({ snapshot: snapshotOf(poster()), previousStates: [{ id: 'a' }, { id: 'poster' }] } as never);
    await mount(poster());
    await act(async () => queue().onToggleSelectMode());
    for (const id of ['a', 'poster']) await act(async () => queue().onToggleSelected(id));
    await act(async () => queue().onBatch('hidden'));
    expect(toast.toasts()[0].description).toBe('Their questions for other days went with them.');
    save.mockRestore();
  });

  it('opens each row with its questions, and leads from one to another', async () => {
    await mount(poster());
    await press('poster~2');
    expect([openRow(), detail().card.part?.shows]).toEqual(['poster~2', [2]]);
    expect(detail().rows!.map(({ part }) => part!.shows)).toEqual([[0, 1], [2], [3]]);
    await act(async () => detail().onOpenRow!('poster~3'));
    expect([openRow(), detail().card.part?.shows]).toEqual(['poster~3', [3]]);
  });

  it('goes on with the next row after an answer, also of the same card, and leaves the others where they are', async () => {
    await mount(poster());
    await press('poster');
    await receive(poster({ metadata: answers({ 0: {} }) }));
    expect(openRow()).toBe('poster');
    await receive(poster({ metadata: answers({ 0: {}, 1: {} }) }));
    expect([openRow(), keys()]).toEqual(['z', ['a', 'z', 'poster~2', 'poster~3']]);
    await press('poster~2');
    await receive(poster({ metadata: answers({ 0: {}, 1: {}, 2: {} }) }));
    expect(openRow()).toBe('poster~3');
  });

  it('opens the row that is needed first from a link, and the open one again after a reload', async () => {
    await mount(poster());
    await press('poster~3');
    await reload(poster());
    await act(async () => page.jump('poster'));
    expect(openRow()).toBe('poster');
  });

  it('keeps the open row, without a new start, when its question moves, and when rows part and join', async () => {
    const whole = [asks('Which colour?'), asks('Print it?')];
    const list = (items: InboxCard['items']) => cards(['a'], ['poster', { askMessageId: 'ask', items }]);
    await mount(list(whole));
    await press('poster');
    const start = mounted();
    await receive(list([whole[0], asks('Print it?', soon)]));
    expect([keys(), openRow()]).toEqual([['a', 'poster~0', 'poster~1'], 'poster']);
    await press('poster~1');
    const other = mounted();
    expect(other).not.toBe(start);
    await receive(list([whole[0], asks('Print it?', late)]));
    expect([openRow(), detail().card.part?.shows, mounted()]).toEqual(['poster~1', [1], other]);
    await receive(list([asks('Which colour?', late), asks('Print it?', late)]));
    expect([keys(), openRow(), mounted()]).toEqual([['a', 'poster'], 'poster', other]);
  });

  it('does not start the open card anew with each reading once its thread went to another group', async () => {
    const list = poster();
    await mount(list, WS.studio);
    await press('poster~2');
    const start = mounted();
    await receive(move(list, 'poster'));
    expect([detail().card.id, mounted()]).toEqual(['poster', start]);
    await receive(move(list, 'poster'));
    expect([detail().card.id, mounted()]).toEqual(['poster', start]);
  });

  it('keeps a row that words settled open while the person is still at it, and one that a press answered not', async () => {
    await mount(poster());
    await press('poster~2');
    let busy = true;
    const stop = watchCard('poster', () => busy);
    await receive(poster({ metadata: answers({ 2: { by: 'words' } }) }));
    expect([detail().card.id, detail().card.part?.shows, keys()]).toEqual(['poster', [2], ['a', 'poster~0', 'z', 'poster~3']]);
    busy = false;
    await act(async () => stop());
    expect(openRow()).toBe('poster~3');
    const stay = watchCard('poster', () => true);
    await receive(poster({ metadata: answers({ 2: { by: 'words' }, 3: {} }) }));
    expect(detail().card.part?.shows).not.toEqual([3]);
    stay();
  });

  it('has one row in Later and Closed, and one while only a single day is left', async () => {
    await mount(poster({ status: 'snoozed', snoozedUntil: '2027-01-01T00:00:00Z' }));
    expect(keys()).toEqual(['a', 'z']);
    await tab('later');
    expect(keys()).toEqual(['poster']);
    await receive(poster({ status: 'done' }));
    await tab('closed');
    expect(keys()).toEqual(['poster']);
  });
});

describe('a question of Flow', () => {
  const asks = (id: string) => ({ threadId: null, sender: 'Web shop', metadata: { flowAsk: id, flowOrder: 1, flowTitle: `Title of ${id}` } }) as Partial<InboxCard>;
  const list = cards(['a'], ['q1', asks('ask-1')], ['q2', asks('ask-2')]);
  type Opened = { card: InboxCard; onBack: () => void };
  /** Its own card, which comes with the list. */
  const questionIn = (node: ReactNode): Opened | null => {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<{ children?: ReactNode }>(child)) continue;
      if ('own' in child.props) return child.props as unknown as Opened;
      const found = questionIn(child.props.children);
      if (found) return found;
    }
    return null;
  };
  const question = () => questionIn(view);
  const shown = () => [openCard(), question()?.card.id ?? null];

  it('opens as its own card and stands in no group', async () => {
    await mount(list);
    await press('q1');
    expect(shown()).toEqual([null, 'q1']);
    const label = queue().workspaceLabelFor!;
    expect([label(list[0]), label(list[1])]).toEqual([WS.studio, null]);
  });

  it('gives way to the next one when it is answered, and is open again when it comes back', async () => {
    await mount(list);
    await press('q1');
    await receive(change(list, 'done', 'q1'));
    expect(shown()).toEqual([null, 'q2']);
    await act(async () => page.jump('q1'));
    await receive(list);
    expect([shown(), queue().statusTab]).toEqual([[null, 'q1'], 'open']);
  });

  it('closes when the list has it no more, says which one, and keeps it for as long as words are typed on it', async () => {
    const gone = list.filter(({ id }) => id !== 'q1');
    await mount(list);
    await press('q1');
    writeNote(fieldOf({ ask: 'ask-1' }), 'Send a copy to Dana Reyes.');
    await receive(gone);
    expect(question()?.card).toMatchObject({ id: 'q1', status: 'done' });
    await receive([...gone]);
    expect(question()?.card.id).toBe('q1');
    await press('q2');
    expect(shown()).toEqual([null, 'q2']);
    await receive(gone.filter(({ id }) => id !== 'q2'));
    expect(shown()).toEqual(['a', null]);
  });

  it('is still there for somebody who types when another window answers it', async () => {
    await mount(list);
    await press('q1');
    writeNote(fieldOf({ ask: 'ask-1' }), 'Send a copy to Dana Reyes.');
    await receive(change(list, 'done', 'q1'));
    expect(question()?.card).toMatchObject({ id: 'q1', status: 'done' });
  });
});
