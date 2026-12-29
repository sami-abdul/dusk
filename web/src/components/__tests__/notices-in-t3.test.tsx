import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageAlertAnswer, PageAlertVerdict } from '@dusk/shared';
import { mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

/** The notices of the page itself, by their name. */
const own = vi.hoisted(() => ({ shown: new Map<string, unknown>() }));
vi.mock('@/components/liquid-glass/glass-toast', () => {
  const queue = Object.assign((title: ReactNode, { id }: { id: string }) => void own.shown.set(id, title), { dismiss: (id: string) => void own.shown.delete(id) });
  return { toast: queue, createToaster: () => queue };
});
vi.mock('@/components/CardGlassToaster', () => ({ CardGlassToaster: () => null }));
vi.mock('@/lib/alert-sound', () => ({
  allowSoundWithAPress: () => () => {}, onSoundAllowed: () => () => {}, playSound: async () => true, soundAllowed: () => true, soundReady: async () => true,
}));
vi.mock('@/lib/browser-push', () => ({ thisBrowser: async () => 'in-t3' }));
/** What T3's window draws, and what it was told. */
const t3 = vi.hoisted(() => ({ draws: ['notices'], sent: [] as Record<string, unknown>[], gone: [] as string[], givesBack: (_id: string) => {} }));
vi.mock('@/lib/inside-t3', () => ({
  isInsideT3: () => true,
  t3Draws: (what: string) => t3.draws.includes(what),
  sendNotice: (notice: Record<string, unknown>) => void t3.sent.push(notice),
  takeNoticeBack: (id: string) => void t3.gone.push(id),
  onNoticeBack: (hear: (id: string) => void) => { t3.givesBack = hear; return () => {}; },
}));

const { NewCardNotices } = await import('@/components/NewCardNotices');
const { cardOfNotice } = await import('@/components/inside-t3/useT3Notices');
const { takeAllBack } = await import('@/lib/t3-notices');
const { chooseAlerts, chosenAlerts } = await import('@/lib/alert-choice');
const { notifyPageAlert } = await import('@/lib/live-events');

const card = (id: string, patch: Partial<InboxCard> = {}) => ({
  id, kind: 'decision', status: 'open', title: 'Input requested in T3', summary: `Pick ${id}`, body: '', metadata: {}, items: [], sender: null,
  source: 't3_question', threadTitle: `Shop ${id}`, workspace: 'services', groupId: 'group_n', askCreatedAt: '2026-01-01T09:00:00Z', ...patch,
}) as unknown as InboxCard;

let cards: InboxCard[];
let hidden: boolean;
let notified: boolean;
/** The cards that no browser on this computer showed, or null where a browser's notification is no question. */
let unshown: string[] | null;
let focused: boolean;
let openCardId: string | null;
let answers: PageAlertAnswer[];
let again: () => void;
const snapshotOf = () => ({
  cards, workspaces: [], contextVisibility: { contexts: [{ contextId: 'group_n', label: 'Northwind', workspaceIds: [] }], movedGroups: {}, hiddenContextIds: [], hiddenWorkspaceIds: [] },
}) as unknown as DashboardSnapshot;

async function open() {
  const { useState } = await import('react');
  await mount(() => {
    const [, set] = useState(0);
    again = () => set((n) => n + 1);
    return <NewCardNotices snapshot={snapshotOf()} phone covered={false} openCardId={openCardId} tallHead={false} chatOpen={false} onOpen={() => {}} />;
  }, (view) => view);
}
const turn = (next: InboxCard[]) => act(async () => { cards = next; again(); });
const givesBack = () => act(async () => t3.givesBack(String(t3.sent.at(-1)!.id)));
const comes = (...ids: string[]) => act(async () => { notifyPageAlert(JSON.stringify({ id: `alert-${ids}-${Math.random()}`, cardIds: ids })); });

beforeEach(() => {
  [cards, hidden, notified, answers] = [[], true, false, []];
  [unshown, focused, openCardId] = [null, false, null];
  own.shown.clear();
  Object.assign(t3, { draws: ['notices'], sent: [], gone: [] });
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
  const session = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => void session.set(key, value) });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, location: { hostname: '127.0.0.1' } }));
  vi.stubGlobal('navigator', { userAgent: 'Electron', maxTouchPoints: 0 });
  vi.stubGlobal('document', Object.defineProperties(new EventTarget(), { hidden: { get: () => hidden } }));
  Object.assign(document, { hasFocus: () => focused });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/alerts/page/unshown') return new Response(JSON.stringify({ due: unshown }), { headers: { 'content-type': 'application/json' } });
    answers.push(JSON.parse(String(init.body)));
    const verdict: PageAlertVerdict = { due: ['a', 'b', 'c'].filter((id) => cards.some((one) => one.id === id)), sound: null, notified, ...(unshown && { unsure: true }) };
    return new Response(JSON.stringify(verdict), { headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(async () => {
  await unmountAll();
  takeAllBack();
  vi.unstubAllGlobals();
});

describe('A card that needs the person while T3 shows something else', () => {
  it('is one notice of T3\'s window for all that come together, once, and says that the page is there', async () => {
    expect(chosenAlerts()).toBe('notices');
    cards = [card('a'), card('b')];
    await open();
    await comes('a', 'b');
    expect(answers[0]).toMatchObject({ browser: 'in-t3', inUse: false, inT3: true });
    expect(t3.sent).toMatchObject([{ title: '2 new cards need you', card: 'a' }]);
    expect(own.shown.size).toBe(0);
    // The server names a card again as long as no notification of it got through.
    await comes('a', 'b');
    expect(t3.sent).toHaveLength(1);
    // Back on the page it says nothing of them a second time.
    hidden = false;
    await comes('a', 'b');
    expect(own.shown.size).toBe(0);
  });

  it('goes once all of its cards are dealt with, and a press leads to one that still waits', async () => {
    cards = [card('a'), card('b')];
    await open();
    await comes('a', 'b');
    const [{ id }] = t3.sent;
    await turn([card('a', { status: 'done' }), card('b')]);
    expect(t3.gone).toEqual([]);
    expect(cardOfNotice(snapshotOf(), 'a')).toBe('b');
    expect(cardOfNotice(snapshotOf(), 'b')).toBe('b');
    await turn([card('a', { status: 'done' }), card('b', { askCreatedAt: '2026-01-02T09:00:00Z' })]);
    expect(t3.gone).toEqual([id]);
    // What it asks since is new.
    await comes('b');
    expect(t3.sent.map(({ card: one }) => one)).toEqual(['a', 'b']);
  });

  it('waits for the state that brings the card', async () => {
    await open();
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ due: ['a'], sound: null, notified: false }), { headers: { 'content-type': 'application/json' } }));
    await comes('a');
    expect(t3.sent).toEqual([]);
    await turn([card('a')]);
    expect(t3.sent).toMatchObject([{ title: 'Pick a', card: 'a' }]);
  });

  it('does not wait for one that never comes, also without a new state', async () => {
    vi.useFakeTimers();
    try {
      cards = [card('a')];
      await open();
      vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ due: ['a', 'b'], sound: null, notified: false }), { headers: { 'content-type': 'application/json' } }));
      await comes('a', 'b');
      expect(t3.sent).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
      expect(t3.sent).toMatchObject([{ title: 'Pick a', card: 'a' }]);
      // It is told of by itself when it comes after all, and the first is not told again.
      await turn([card('a'), card('b')]);
      expect(t3.sent.slice(1)).toMatchObject([{ title: 'Pick b', card: 'b' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes from this window also after another one struck it off the list', async () => {
    cards = [card('a')];
    await open();
    await comes('a');
    const [{ id }] = t3.sent;
    localStorage.setItem('command-inbox-t3-notices', '{}');
    await turn([card('a', { status: 'done' })]);
    expect(t3.gone).toEqual([id]);
  });

  it('goes from this window also after its page was loaded anew', async () => {
    // What this window noted before its page was loaded.
    sessionStorage.setItem('command-inbox-t3-notices', JSON.stringify({ before: [{ card: 'a', ask: '2026-01-01T09:00:00Z' }] }));
    cards = [card('a')];
    await open();
    expect(t3.gone).toEqual([]);
    await turn([card('a', { status: 'done' })]);
    expect(t3.gone).toEqual(['before']);
  });

  it('of a card that comes late is the page\'s own when T3 gives it back', async () => {
    cards = [card('a')];
    await open();
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ due: ['b'], sound: null, notified: false }), { headers: { 'content-type': 'application/json' } }));
    await comes('b');
    hidden = false;
    await turn([card('a'), card('b')]);
    expect(t3.sent).toMatchObject([{ card: 'b' }]);
    await givesBack();
    expect(own.shown.size).toBe(1);
  });

  it('leads to the card that still waits also when the alert named a part of the other', async () => {
    const snapshot = { ...snapshotOf(), cards: [card('a', { status: 'done' }), card('b')] } as DashboardSnapshot;
    localStorage.setItem('command-inbox-t3-notices', JSON.stringify({ both: [{ card: 'part-of-a', on: 'a', ask: 'x' }, { card: 'b', on: 'b', ask: '2026-01-01T09:00:00Z' }] }));
    expect(cardOfNotice(snapshot, 'a')).toBe('b');
  });

  it('is left to a page or a browser on this computer that shows it, also while the page is in view', async () => {
    cards = [card('a')];
    notified = true;
    await open();
    for (unshown of [null, []]) {
      hidden = true;
      await comes('a');
      hidden = false;
      await comes('a');
      expect([t3.sent, own.shown.size]).toEqual([[], 0]);
    }
  });

  it('comes from T3 when the browser that gets the notification is closed, or nobody can say', async () => {
    cards = [card('a'), card('b')];
    [notified, unshown] = [true, ['b']];
    await open();
    await comes('a', 'b');
    expect(t3.sent).toMatchObject([{ title: 'Pick b', card: 'b' }]);
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (...asked) => (asked[0] === '/api/alerts/page/unshown' ? new Response('{}', { status: 502 }) : answer(...asked)));
    await comes('a');
    expect(t3.sent.map(({ card: one }) => one)).toEqual(['b', 'a']);
    // Where T3 shows no notices the page keeps it for the next look.
    t3.draws = [];
    cards = [card('c')];
    await turn(cards);
    await comes('c');
    expect([t3.sent.length, own.shown.size]).toEqual([2, 1]);
  });

  it('goes to T3 also while the page is in view there, and stands on the page once T3 gives it back', async () => {
    hidden = false;
    await open();
    for (focused of [false, true]) {
      own.shown.clear();
      const one = focused ? 'b' : 'a';
      await turn([card(one)]);
      await comes(one);
      expect(t3.sent.at(-1)).toMatchObject({ title: `Pick ${one}`, card: one });
      expect(own.shown.size).toBe(0);
      act(() => t3.givesBack('of-another-window'));
      expect(own.shown.size).toBe(0);
      await givesBack();
      expect(own.shown.size).toBe(1);
    }
    // It is not told again.
    await comes('b');
    expect(t3.sent).toHaveLength(2);
  });

  it('goes nowhere while the person has the card itself before their eyes, and to T3 when another program is in front', async () => {
    cards = [card('a')];
    [hidden, focused, openCardId] = [false, true, 'a'];
    await open();
    await comes('a');
    expect([t3.sent, own.shown.size]).toEqual([[], 0]);
    await unmountAll();
    [cards, focused, openCardId] = [[card('b')], false, 'b'];
    await open();
    await comes('b');
    expect(t3.sent).toMatchObject([{ card: 'b' }]);
  });

  it('waits on the page for the next look where T3 shows no notices', async () => {
    cards = [card('a')];
    t3.draws = [];
    await open();
    await comes('a');
    expect([t3.sent, own.shown.size]).toEqual([[], 1]);
  });

  it('says nothing once the person turned it off, and is taken back when the page is signed out', async () => {
    cards = [card('a')];
    await open();
    await comes('a');
    const [{ id }] = t3.sent;
    takeAllBack();
    expect(t3.gone).toEqual([id]);
    chooseAlerts('off');
    await turn([card('b')]);
    await comes('b');
    expect(t3.sent).toHaveLength(1);
  });
});
