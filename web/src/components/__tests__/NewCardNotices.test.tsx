import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BRAND, type PageAlertAnswer, type PageAlertVerdict } from '@dusk/shared';
import { AGENTS, words } from '@/components/access/__tests__/browser';
import { NewCardNotices } from '@/components/NewCardNotices';
import { newCardWords } from '@/components/new-card-words';
import { findAll, mount, unmountAll, type Mounted } from '@/components/onboarding/__tests__/harness';
import { lastShown } from '@/components/inbox/queue-place';
import { chooseAlerts } from '@/lib/alert-choice';
import { notifyPageAlert } from '@/lib/live-events';
import type { ContextVisibilityEntry, DashboardSnapshot, InboxCard } from '@/lib/types';

interface Notice {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  action: { label: string; onAction: () => void };
  onDismiss?: () => void;
}
/** A queue as the library has it: a notice takes the place of the one with its name, and hears of its end before it is gone. */
function queueOf() {
  const queue = {
    shown: [] as Notice[],
    /** How often one was shown or changed. Each time its time starts anew. */
    said: 0,
    show: Object.assign((title: ReactNode, options: Omit<Notice, 'title'>) => {
      queue.said += 1;
      queue.shown = [{ title, ...options }, ...queue.shown.filter(({ id }) => id !== options.id)];
    }, {
      dismiss: (id: string) => {
        queue.shown.find((one) => one.id === id)?.onDismiss?.();
        queue.shown = queue.shown.filter((one) => one.id !== id);
      },
    }),
  };
  return queue;
}
const queues = vi.hoisted(() => ({}) as { page: ReturnType<typeof queueOf>; own: ReturnType<typeof queueOf> });
vi.mock('@/components/liquid-glass/glass-toast', () => {
  const to = (name: 'page' | 'own') => Object.assign(
    (title: ReactNode, options: Omit<Notice, 'title'>) => queues[name].show(title, options), { dismiss: (id: string) => queues[name].show.dismiss(id) });
  return { toast: to('page'), createToaster: () => to('own') };
});
vi.mock('@/components/CardGlassToaster', () => ({ CardGlassToaster: () => null }));

/** What the browser does with the sound, and whether the device then starts. */
const sound = vi.hoisted(() => ({ lets: true, starts: true, played: 0, allowed: new Set<() => void>(), presses: 0 }));
vi.mock('@/lib/alert-sound', () => ({
  allowSoundWithAPress: () => { sound.presses += 1; return () => { sound.presses -= 1; }; },
  onSoundAllowed: (listener: () => void) => { sound.allowed.add(listener); return () => sound.allowed.delete(listener); },
  playSound: async () => { sound.played += 1; sound.lets &&= sound.starts; return sound.lets; },
  soundAllowed: () => sound.lets,
  soundReady: async () => sound.lets,
}));
/** Whether the server sends the system's notification to this browser. */
const browser = vi.hoisted(() => ({ notified: true }));
vi.mock('@/lib/browser-push', () => ({ thisBrowser: async () => 'https://push.example/1' }));

const group = (contextId: string, label: string): ContextVisibilityEntry => ({
  contextId, label, description: null, workspaceIds: [], hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
});
const card = (id: string, patch: Partial<InboxCard> = {}) => ({
  id, kind: 'decision', status: 'open', title: 'Input requested in T3', summary: `Pick ${id}`, body: '', metadata: {}, items: [], sender: null,
  source: 't3_question', threadTitle: 'Print shop', workspace: 'services', groupId: 'group_n', askCreatedAt: '2026-01-01T09:00:00Z', ...patch,
}) as unknown as InboxCard;

let cards: InboxCard[];
const snapshotOf = () => ({
  cards, workspaces: [], contextVisibility: { contexts: [group('group_n', 'Northwind'), group('group_h', 'Harbor')], movedGroups: {}, hiddenContextIds: [], hiddenWorkspaceIds: [] },
}) as unknown as DashboardSnapshot;

let page: { hidden: boolean; focused: boolean; covered: boolean; openCardId: string | null; phone: boolean; loaded: boolean };
let answers: PageAlertAnswer[];
/** What the server says to an answer. By itself it names all cards, and rings where that is wanted and possible. */
let verdict: (answer: PageAlertAnswer) => PageAlertVerdict | Promise<never>;
let asked: string[];
const opened = vi.fn();
let screen: Mounted;

const shot = () => <NewCardNotices snapshot={page.loaded ? snapshotOf() : null} phone={page.phone} covered={page.covered} openCardId={page.openCardId} tallHead={false} chatOpen={false} onOpen={opened} />;
let again: () => void;
/** The page with the notices. What it looks like changes with `turn`. */
async function open() {
  const { useState } = await import('react');
  screen = await mount(() => {
    const [, set] = useState(0);
    again = () => set((n) => n + 1);
    return shot();
  }, (view) => view);
}
const turn = (change: Partial<typeof page> = {}) => act(async () => { Object.assign(page, change); again(); });
const look = (change: Partial<typeof page>) => act(async () => { Object.assign(page, change); document.dispatchEvent(new Event('visibilitychange')); });
/** The server names cards that newly need the person. */
const comes = (...ids: string[]) => act(async () => { asked = ids; notifyPageAlert(JSON.stringify({ id: `alert-${ids}`, cardIds: ids })); });
/** The server names cards whose day has come, by that day, and others that are new. */
const dayComes = (days: Record<string, string>, ...others: string[]) => act(async () => {
  asked = [...Object.keys(days), ...others];
  notifyPageAlert(JSON.stringify({ id: `alert-${asked}`, cardIds: asked, days }));
});
const read = (node: ReactNode) => words(renderToStaticMarkup(<>{node}</>));
const seen = (queue = queues.own) => queue.shown.map(({ title, description, action }) => [read(title), read(description), action.label]);

beforeEach(() => {
  queues.page = queueOf();
  queues.own = queueOf();
  Object.assign(sound, { lets: true, starts: true, played: 0, presses: 0 });
  sound.allowed.clear();
  browser.notified = true;
  page = { hidden: false, focused: true, covered: false, openCardId: null, phone: false, loaded: true };
  cards = ['a', 'b', 'c', 'd'].map((id) => card(id));
  answers = [];
  verdict = ({ sound: can }) => ({ due: asked, sound: can === 'ready' ? 'play' : can === 'blocked' ? 'missed' : null, notified: browser.notified });
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, location: { hostname: 'dusk.example.com' } }));
  vi.stubGlobal('navigator', { userAgent: AGENTS.macChrome, maxTouchPoints: 0 });
  vi.stubGlobal('document', Object.defineProperties(new EventTarget(), { hidden: { get: () => page.hidden } }));
  Object.assign(document, { hasFocus: () => page.focused && !page.hidden });
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const answer = JSON.parse(String(init.body)) as PageAlertAnswer;
    answers.push(answer);
    return Response.json(await verdict(answer));
  });
  chooseAlerts('notices');
});
afterEach(async () => {
  await unmountAll();
  opened.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a new card while the page is open', () => {
  it('has a notice with its name, where it is from and the way to it', async () => {
    await open();
    await comes('a');
    expect(answers).toEqual([{ id: 'alert-a', browser: 'https://push.example/1', inUse: true, sound: 'off' }]);
    expect(seen()).toEqual([['Pick a', 'Print shop · Northwind', 'Open']]);
    expect(sound.played).toBe(0);
    queues.own.shown[0].action.onAction();
    expect(opened).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('is the card of the tasks when the agent at work on them asks', async () => {
    const request = { words: 'Close the first', askedAt: '', press: 'p', messageId: 'm', machine: 'Studio', project: 'Website', state: 'asks', ask: card('ask') } as const;
    cards = [card('tasks', { kind: 'tracker_triage', title: '3 tracker items due', summary: '3 tracker items due', request })];
    await open();
    await comes('ask');
    expect(seen()).toEqual([['3 tracker items due', 'The agent asks you · Northwind', 'Open']]);
    queues.own.shown[0].action.onAction();
    expect(opened).toHaveBeenCalledExactlyOnceWith('tasks');
    // On the screen it needs neither a notice nor a sound.
    chooseAlerts('sound');
    await turn({ openCardId: 'tasks' });
    await comes('ask');
    expect([seen(), answers.at(-1)?.sound]).toEqual([[], 'off']);
  });

  it('is one notice with the others that come with it or soon after, and says how many there are', async () => {
    cards[1] = card('b', { threadTitle: 'Invoices' });
    await open();
    await comes('a');
    await comes('b', 'c');
    expect(seen()).toEqual([['3 new cards need you', 'Print shop, Invoices', 'Open']]);
    // One of them is answered on the phone. An update that changes nothing here does not start its time anew.
    cards = cards.map((one) => (one.id === 'b' ? { ...one, status: 'done' } : one));
    await turn();
    expect(seen()).toEqual([['2 new cards need you', 'Print shop', 'Open']]);
    const { said } = queues.own;
    await turn();
    expect(queues.own.said).toBe(said);
    cards = cards.filter(({ id }) => id === 'd');
    await turn();
    expect(seen()).toEqual([]);
  });

  it('has none any more once it is on the screen, and the others that came with it keep theirs', async () => {
    await open();
    await comes('a', 'b');
    await turn({ openCardId: 'a' });
    expect(seen()).toEqual([['Pick b', 'Print shop · Northwind', 'Open']]);
    await turn({ openCardId: 'b' });
    expect(seen()).toEqual([]);
  });

  it('has none where the open card leads to it, because it came later in the same thread', async () => {
    const thread = { threadId: 'thread-1' };
    cards = [card('a', { ...thread, askCreatedAt: '2026-01-01T10:00:00Z' }), card('b', { ...thread, askCreatedAt: '2026-01-01T11:00:00Z' }), card('c', { threadId: 'thread-2', askCreatedAt: '2026-01-01T12:00:00Z' })];
    page.openCardId = 'a';
    await open();
    await comes('b', 'c');
    expect(seen()).toEqual([['Pick c', 'Print shop · Northwind', 'Open']]);
  });

  it('starts anew after the person closed a notice', async () => {
    await open();
    await comes('a', 'b');
    await act(async () => { queues.own.show.dismiss('new-cards'); });
    await turn();
    expect(seen()).toEqual([]);
    await comes('c');
    expect(seen()).toEqual([['Pick c', 'Print shop · Northwind', 'Open']]);
  });

  it('still has one when it was named in the last moment of another', async () => {
    const [first, late] = cards;
    cards = [first];
    await open();
    await comes('a');
    await comes('b');
    await act(async () => { queues.own.show.dismiss('new-cards'); });
    cards = [first, late];
    await turn();
    expect(seen()).toEqual([['Pick b', 'Print shop · Northwind', 'Open']]);
  });

  it('has one for each time it asks, though the server names it again while no notification gets through', async () => {
    await open();
    await comes('a');
    await act(async () => { queues.own.show.dismiss('new-cards'); });
    await comes('b');
    await turn({ openCardId: 'b' });
    await turn({ openCardId: null });
    await comes('a', 'b');
    expect(seen()).toEqual([]);
    // What it asks now comes a moment after its name.
    cards[0] = card('a', { askCreatedAt: '2026-01-01T10:00:00Z' });
    await turn();
    expect(seen()).toEqual([['Pick a', 'Print shop · Northwind', 'Open']]);
  });

  it('is shown when the list with it comes a moment after its name, and not once a later list was without it', async () => {
    const [late] = cards;
    cards = [];
    await open();
    await comes('a');
    expect(seen()).toEqual([]);
    cards = [late];
    await turn();
    expect(seen()).toHaveLength(1);
    cards = [];
    await turn();
    await comes('b');
    vi.advanceTimersByTime(5_001);
    await turn();
    // Somebody dealt with it before this page had it. When it asks again, the server says so again.
    cards = [card('b')];
    await turn();
    expect(seen()).toEqual([]);
  });

  it('moves when the page changes between phone and computer, as on a tablet that is turned', async () => {
    await open();
    await comes('a');
    await turn({ phone: true });
    expect([seen(), seen(queues.page)]).toEqual([[], [['Pick a', 'Print shop · Northwind', 'Open']]]);
    await act(async () => { queues.page.show.dismiss('new-cards'); });
    await turn({ phone: false });
    expect([seen(), seen(queues.page)]).toEqual([[], []]);
  });

  it('stands with the notices of the page on a phone, which has one place for all', async () => {
    page.phone = true;
    await open();
    await comes('a');
    expect([seen(queues.page), seen(), screen.view()]).toEqual([[['Pick a', 'Print shop · Northwind', 'Open']], [], expect.anything()]);
    expect(findAll(screen.view(), ({ props }) => props['aria-label'] === 'New cards')).toEqual([]);
  });

  it('is nothing the page tells of when the server does not answer, and nothing fails', async () => {
    verdict = () => Promise.reject(new Error('gone'));
    await open();
    await comes('a');
    expect(seen()).toEqual([]);
  });
});

describe('a card whose day has come while the page is open', () => {
  const TUESDAY = '2026-12-29';
  const neededOn = (day: string, at: string | null = null) => ({ items: [{ ask: 'Pick', needed: { day, at, is: 'by', quote: '', messageId: null, saidBy: 'agent' } }] }) as unknown as Partial<InboxCard>;
  const close = () => act(async () => { queues.own.show.dismiss('new-cards'); });
  beforeEach(() => {
    vi.setSystemTime(new Date(2026, 11, 29, 9));
    cards = ['a', 'b', 'c', 'd'].map((id) => card(id, neededOn(TUESDAY)));
  });

  it('says so once, also when the page told of it as it came', async () => {
    cards[1] = card('b', neededOn(TUESDAY, new Date(2026, 11, 29, 20).toISOString()));
    await open();
    await comes('a');
    await close();
    await dayComes({ a: TUESDAY });
    expect(seen()).toEqual([['Pick a', 'Needed today · Print shop · Northwind', 'Open']]);
    await close();
    await dayComes({ a: TUESDAY });
    expect(seen()).toEqual([]);
    await dayComes({ b: TUESDAY });
    expect(seen()).toEqual([['Pick b', 'Needed today, 20:00 · Print shop · Northwind', 'Open']]);
  });

  it('is the card that the asking agent works on, with the time of what the agent asks', async () => {
    const ask = card('ask', neededOn(TUESDAY, new Date(2026, 11, 29, 20).toISOString()));
    const request = { words: 'Close the first', askedAt: '', press: 'p', messageId: 'm', machine: 'Studio', project: 'Website', state: 'asks', ask } as const;
    cards = [card('tasks', { kind: 'tracker_triage', title: '3 tracker items due', summary: '3 tracker items due', request, ...neededOn('2026-12-28') })];
    await open();
    await dayComes({ ask: TUESDAY });
    expect(seen()).toEqual([['3 tracker items due', 'Needed today, 20:00 · The agent asks you · Northwind', 'Open']]);
  });

  it('says on the evening before what has to be done early the next day, and only counts it with one for today', async () => {
    const WEDNESDAY = '2026-12-30';
    for (const [index, id] of ['a', 'b'].entries()) cards[index] = card(id, neededOn(WEDNESDAY, new Date(2026, 11, 30, 7 + index, 5).toISOString()));
    await open();
    await dayComes({ a: WEDNESDAY });
    expect(seen()).toEqual([['Pick a', 'Needed tomorrow by 07:05 · Print shop · Northwind', 'Open']]);
    await dayComes({ b: WEDNESDAY });
    expect(seen()).toEqual([['2 cards need you by tomorrow morning', 'Pick a, Pick b', 'Open']]);
    await dayComes({ c: TUESDAY });
    expect(seen()).toEqual([['3 cards need you', 'Pick a, Pick b, Pick c', 'Open']]);
  });

  it('names the question whose day has come, on a card with others, and opens the row of that one', async () => {
    const ask = (words: string, day: string) => ({ ask: words, defaultAction: '', reversible: false, deadlinePkt: null, needed: { day, at: null, is: 'by', quote: day, messageId: 'm', saidBy: 'agent' } });
    cards = [card('a', { summary: 'Pay the hall?', askMessageId: 'ask', items: [ask('Pay the hall?', '2026-12-28'), ask('Print the poster?', TUESDAY), ask('Post it?', '2026-12-31')] as unknown as InboxCard['items'] })];
    await open();
    await dayComes({ a: TUESDAY });
    expect(seen()).toEqual([['Print the poster?', 'Needed today · Print shop · Northwind', 'Open']]);
    queues.own.shown[0].action.onAction();
    expect(opened).toHaveBeenCalledWith('a', 1);

    // On the screen another row of the card has only a line that leads there.
    await close();
    page.openCardId = 'a';
    const later = { a: '2026-12-31' };
    vi.setSystemTime(new Date(2026, 11, 31, 9));
    lastShown.row = { cardId: 'a', questions: [0], alone: false };
    await turn();
    await dayComes(later);
    expect(seen()).toEqual([['Post it?', 'Needed today · Print shop · Northwind', 'Open']]);
    lastShown.row = { cardId: 'a', questions: [2], alone: false };
    await turn();
    expect(seen()).toEqual([]);
    lastShown.row = null;
  });

  it('is named with the others of its morning, and only counted with one that is new', async () => {
    cards.push(card('new'));
    await open();
    await dayComes({ a: TUESDAY, b: TUESDAY });
    expect(seen()).toEqual([['2 cards need you today', 'Pick a, Pick b', 'Open']]);
    await dayComes({ c: TUESDAY, d: TUESDAY });
    expect(seen()).toEqual([['4 cards need you today', 'Pick a, Pick b, Pick c and 1 more', 'Open']]);
    await comes('new');
    expect(seen()).toEqual([['5 cards need you', 'Print shop', 'Open']]);
  });

  it('says how many more there are where the card on the screen is for today as well', async () => {
    page.openCardId = 'a';
    await open();
    await dayComes({ a: TUESDAY, b: TUESDAY, c: TUESDAY });
    expect(seen()).toEqual([['2 more cards need you today', 'Pick b, Pick c', 'Open']]);
    cards[0] = card('a', { ...neededOn(TUESDAY), status: 'done' });
    await turn();
    expect(seen()).toEqual([['2 cards need you today', 'Pick b, Pick c', 'Open']]);
  });

  it('has no notice any more once it is moved to another day, and has one again on that day', async () => {
    await open();
    await dayComes({ a: TUESDAY });
    expect(seen()).toHaveLength(1);
    cards[0] = card('a', neededOn('2026-12-31'));
    await turn();
    expect(seen()).toEqual([]);
    vi.setSystemTime(new Date(2026, 11, 31, 9));
    await dayComes({ a: '2026-12-31' });
    expect(seen()).toEqual([['Pick a', 'Needed today · Print shop · Northwind', 'Open']]);
  });
});

describe('what a page tells the server, and whether it shows the card', () => {
  it.each<[string, Partial<typeof page>, { choice?: 'off' | 'notices' | 'sound'; notified?: boolean }, { inUse: boolean; sound: string; shows: boolean }]>([
    ['is worked in', {}, {}, { inUse: true, sound: 'off', shows: true }],
    ['stands half behind another window', { focused: false }, {}, { inUse: false, sound: 'off', shows: true }],
    ['is out of view, where the system tells of it', { hidden: true }, {}, { inUse: false, sound: 'off', shows: false }],
    ['is out of view, and no notification goes to this browser', { hidden: true }, { notified: false }, { inUse: false, sound: 'off', shows: true }],
    ['is covered by setup', { covered: true }, { choice: 'sound' }, { inUse: false, sound: 'ready', shows: false }],
    ['is to show nothing', {}, { choice: 'off' }, { inUse: false, sound: 'off', shows: false }],
    ['is to ring as well', {}, { choice: 'sound' }, { inUse: true, sound: 'ready', shows: true }],
    ['has the card on the screen', { openCardId: 'a' }, { choice: 'sound' }, { inUse: true, sound: 'off', shows: false }],
    ['has another card on the screen', { openCardId: 'b' }, { choice: 'sound' }, { inUse: true, sound: 'ready', shows: true }],
    ['has the card on the screen of a window that nobody looks at', { openCardId: 'a', focused: false }, { choice: 'sound' }, { inUse: false, sound: 'ready', shows: false }],
  ])('when it %s', async (_how, look, { choice = 'notices', notified = true }, { shows, ...said }) => {
    Object.assign(page, look);
    browser.notified = notified;
    chooseAlerts(choice);
    await open();
    await comes('a');
    expect(answers).toEqual([expect.objectContaining(said)]);
    expect([seen().length, sound.played]).toEqual([shows ? 1 : 0, said.sound === 'ready' ? 1 : 0]);
  });

  it('is that it cannot ring yet, as long as the browser waits for a press', async () => {
    chooseAlerts('sound');
    sound.lets = false;
    await open();
    expect(sound.presses).toBe(1);
    await comes('a');
    expect([answers[0].sound, sound.played]).toEqual(['blocked', 0]);
    // Without the sound no press is of use.
    await act(async () => chooseAlerts('notices'));
    expect(sound.presses).toBe(0);
  });
});

describe('a sound that nothing in this browser played', () => {
  const NOTE = [`${BRAND.name} could not ring for a card`, 'Your browser lets it ring once you press something here.', 'Allow sound'];
  beforeEach(() => {
    chooseAlerts('sound');
    sound.lets = false;
  });

  it('is told at the next look at the page, once', async () => {
    page.hidden = true;
    await open();
    await comes('a');
    expect(seen()).toEqual([]);
    await look({ hidden: false });
    expect(seen()).toEqual([NOTE]);
    queues.own.shown[0].action.onAction();
    expect(sound.played).toBe(1);
    queues.own.show.dismiss('no-sound');
    await look({ hidden: true });
    await comes('b');
    await look({ hidden: false });
    expect(seen()).toEqual([]);
  });

  it('waits until the notice of the card is gone, and goes once a press has allowed the sound', async () => {
    await open();
    await comes('a');
    expect(seen()).toEqual([['Pick a', 'Print shop · Northwind', 'Open']]);
    await act(async () => { queues.own.show.dismiss('new-cards'); });
    expect(seen()).toEqual([NOTE]);
    // The press can be the one on the notice, which plays it.
    for (const heard of sound.allowed) heard();
    expect(seen()).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(seen()).toEqual([]);
  });

  it('is still told when the page changes between phone and computer', async () => {
    await open();
    await comes('a');
    await act(async () => { queues.own.show.dismiss('new-cards'); });
    await turn({ phone: true });
    expect([seen(), seen(queues.page)]).toEqual([[], [NOTE]]);
  });

  it('is told as well where the page was to ring and could not', async () => {
    Object.assign(sound, { lets: true, starts: false });
    await open();
    await comes('a');
    expect([answers[0].sound, sound.played]).toEqual(['ready', 1]);
    await act(async () => { queues.own.show.dismiss('new-cards'); });
    expect(seen()).toEqual([NOTE]);
  });

  it.each<[string, () => void]>([
    ['the browser lets the page ring by then', () => { sound.lets = true; }],
    ['the person wants no sound any more', () => chooseAlerts('notices')],
  ])('is not told when %s', async (_why, meanwhile) => {
    page.hidden = true;
    await open();
    await comes('a');
    await act(async () => meanwhile());
    await look({ hidden: false });
    expect(seen()).toEqual([]);
  });

  it.each<[string, keyof typeof AGENTS, boolean, number]>([
    ['Safari on a Mac, whose notification rang', 'mac', true, 0],
    ['Safari on a Mac without notifications', 'mac', false, 1],
    ['Chrome on a Mac, whose notification has no sound', 'macChrome', true, 1],
    // Nobody knows whether the desktop rang.
    ['Chrome on Linux', 'linuxChrome', true, 0],
  ])('is told by %s only where the system was silent too', async (_browser, agent, notified, told) => {
    Object.assign(navigator, { userAgent: AGENTS[agent] });
    Object.assign(page, { hidden: true });
    browser.notified = notified;
    await open();
    await comes('a');
    cards = [];
    await turn();
    await look({ hidden: false });
    expect(seen()).toEqual(told ? [NOTE] : []);
  });
});

describe('the words for new cards', () => {
  const nameOf = () => 'Northwind';
  it('name a card by its thread where its own words are only a state', () => {
    expect(newCardWords([card('a', { kind: 'failed_run', summary: 'Run failed' })], nameOf)).toEqual({ title: 'Print shop', from: 'Run failed · Northwind' });
  });

  it('say nothing twice, and nothing of a group where there is one only', () => {
    expect(newCardWords([card('a', { threadTitle: null, summary: 'Question' })], () => null)).toEqual({ title: 'Question', from: '' });
    // What the list of Flow says stands there letter by letter
    const odd = 'Put a <br> and `two` [three';
    expect(newCardWords([card('a', { threadTitle: null, metadata: { flowAsk: 'q', flowTitle: odd, flowPlace: 'A `b`' } })], () => null)).toEqual({ title: odd, from: 'A `b`' });
  });

  it('name three sources and count the rest', () => {
    const from = ['Print shop', 'Invoices', 'Print shop', 'Price list', 'Website', 'Newsletter'].map((threadTitle, at) => card(`${at}`, { threadTitle }));
    expect(newCardWords(from, nameOf)).toEqual({ title: '6 new cards need you', from: 'Print shop, Invoices, Price list and 2 more' });
  });
});
