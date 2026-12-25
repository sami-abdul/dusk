import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATER_ACTIVITY_CODE } from '@dusk/shared';
import type { Outgoing } from '@/lib/outgoing';
import type { DashboardSnapshot } from '@/lib/types';

// Each window is a fresh load of the modules, and all of them share one `localStorage`, as in a browser.

vi.mock('@/lib/cardToast', () => ({
  cardToast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  cardToastRef: (card: { id: string; title: string }) => ({ cardId: card.id, cardTitle: card.title }),
}));
vi.mock('@/lib/card-moves', () => ({
  sayMoved: vi.fn(),
}));

interface Request { cardId: string; to: string; clientRequestId: string; message?: string; markDone?: boolean; confirmNotDelivered?: boolean; sendAnyway?: string; waitedMs?: number }
type Answer = Response | 'silence' | 'broken';

const listeners = new Map<string, Set<(event: unknown) => void>>();
const fire = (type: string, event: object = {}) => { for (const hear of [...(listeners.get(type) ?? [])]) hear(event); };
let entries: Map<string, string>;
let full = false;
let requests: Request[];
/** What the server makes of a request. Without anything here it takes each. */
let answers: ((request: Request) => Answer | Promise<Answer>)[];
let openCards: string[];
let openItems: object[];
/** What the agent of an open card is asked for, if one has it. */
let request: object | undefined;

const state = () => ({
  serverBootId: 'boot', snapshotSeq: 1, syncedAt: '2026-01-01T00:00:00Z', counts: {}, workspaces: [], workstreams: [], projects: [],
  cards: openCards.map((id) => ({ id, title: id, workspace: 'w', kind: 'decision', status: 'open', threadId: `thread-${id}`, summary: '', items: openItems, metadata: {}, request })),
  comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [], pushStatus: {}, voiceStatus: {},
});
const taken = ({ clientRequestId }: Request) =>
  Response.json({ ok: true, messageId: `t3-${clientRequestId}`, askSuperseded: false, snapshot: state() });
const refused = (error: string, status = 409, more = {}) => Response.json({ error, ...more }, { status });
const away = () => refused('Studio does not answer.', 503, { repeat: true, mayHaveArrived: true });

/** Hands out each lock to one after the other, as a browser does for all of its windows. */
function lockManager() {
  const last = new Map<string, Promise<void>>();
  return {
    async request(name: string, { signal }: { signal: AbortSignal }, work: () => Promise<void>) {
      const before = last.get(name);
      let free!: () => void;
      const mine = new Promise<void>((done) => { free = done; });
      last.set(name, Promise.all([before, mine]).then(() => undefined));
      try {
        await Promise.race([before, new Promise((_, late) => signal.addEventListener('abort', () => late(signal.reason)))]);
        await work();
      } finally {
        free();
      }
    },
  };
}

async function openWindow() {
  vi.resetModules();
  const store = await import('@/lib/outgoing');
  const { holdsUnstored } = await import('@/lib/every-window');
  const { noteMachines, noteStarted, startSending } = await import('@/lib/sending');
  const { sayMoved } = await import('@/lib/card-moves');
  const { cardToast } = await import('@/lib/cardToast');
  const shown: DashboardSnapshot[] = [];
  const stop = startSending((snapshot) => shown.push(snapshot));
  return { ...store, holdsUnstored, noteMachines, noteStarted, startSending, stop, shown, sayMoved: vi.mocked(sayMoved), toast: { success: vi.mocked(cardToast.success), error: vi.mocked(cardToast.error) } };
}
type Page = Awaited<ReturnType<typeof openWindow>>;

const write = (page: Page, message: string, more: Partial<Outgoing> = {}) =>
  page.send({
    cardId: 'card', title: 'Alpha', machine: 'Studio', ask: 'ask-1', text: message, draft: '',
    request: { to: 'reply', message, options: { expectedAskMessageId: 'ask-1' } }, ...more,
  });
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const words = () => requests.map(({ message }) => message);
const waiting = (page: Page) => page.outgoing().map(({ text }) => text);

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-01-01T10:00:00Z') });
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const end = new AbortController();
    setTimeout(() => end.abort(new DOMException('', 'TimeoutError')), ms);
    return end.signal;
  });
  listeners.clear();
  entries = new Map();
  full = false;
  requests = [];
  answers = [];
  openCards = [];
  openItems = [];
  request = undefined;
  const told = (key: string) => setTimeout(() => fire('storage', { key }), 1);
  vi.stubGlobal('window', {
    location: { hostname: 'dusk.example' },
    localStorage: {
      get length() { return entries.size; },
      key: (i: number) => [...entries.keys()][i] ?? null,
      getItem: (key: string) => entries.get(key) ?? null,
      setItem(key: string, text: string) {
        if (full) throw new DOMException('', 'QuotaExceededError');
        entries.set(key, text);
        told(key);
      },
      removeItem(key: string) {
        entries.delete(key);
        told(key);
      },
    },
    addEventListener: (type: string, hear: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(hear);
    },
    removeEventListener: (type: string, hear: (event: unknown) => void) => listeners.get(type)?.delete(hear),
  });
  vi.stubGlobal('navigator', { onLine: true, locks: lockManager() });
  vi.stubGlobal('fetch', vi.fn(async (url: string, { body, signal }: RequestInit = {}) => {
    const [, kind, cardId, way] = /^\/api\/(cards|workstreams\/finished)\/([^/]+)\/(reply|decide)$/.exec(url) ?? [];
    if (!cardId) return Response.json(state());
    const request: Request = { ...(JSON.parse(String(body)) as Request), cardId, to: kind === 'cards' ? way : 'finished' };
    requests.push(request);
    const answer = await (answers.shift() ?? taken)(request);
    if (answer === 'broken') throw new TypeError('Failed to fetch');
    if (answer !== 'silence') return answer;
    return new Promise((_, end) => signal!.addEventListener('abort', () => end(signal!.reason)));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a message from the Inbox', () => {
  it('goes out until T3 has it, always under the same ID', async () => {
    answers = [() => 'broken', () => 'silence', away];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    expect(page.outgoing()).toMatchObject([{ tries: 1, reason: 'Dusk does not answer.', mayHaveArrived: true, stopped: false }]);
    await pass(2_000);
    expect(page.underWay(page.outgoing()[0])).toBe(true);
    await pass(60_000);
    expect(page.outgoing()).toMatchObject([{ tries: 2, reason: 'The connection broke before an answer came.' }]);
    await pass(5_000);
    expect(page.outgoing()).toMatchObject([{ tries: 3, reason: 'Studio does not answer.' }]);
    await pass(9_999);
    expect(requests).toHaveLength(3);
    await pass(1);
    expect(requests).toHaveLength(4);
    expect(new Set(requests.map(({ clientRequestId }) => clientRequestId)).size).toBe(1);
    expect([page.outgoing(), entries.size, page.shown.length]).toEqual([[], 0, 1]);
    expect(page.arrived()).toMatchObject([{ cardId: 'card', text: 'Red', messageId: `t3-${requests[0].clientRequestId}` }]);
    expect(page.toast.success.mock.calls).toEqual([['Reply sent to Studio', { cardId: 'card', cardTitle: 'Alpha' }]]);
    expect(page.toast.error).not.toHaveBeenCalled();
  });

  it('leaves once the page has the state that its answer brought, whatever the page makes of it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openWindow();
    page.stop();
    const stood: string[][] = [];
    page.startSending(() => {
      stood.push(waiting(page));
      throw new Error('This view broke.');
    });
    write(page, 'Red');
    await pass(60_000);
    expect([stood, waiting(page), words()]).toEqual([[['Red']], [], ['Red']]);
  });

  it('is tried every thirty seconds in the end', async () => {
    answers = Array.from({ length: 9 }, () => away);
    write(await openWindow(), 'Red');
    await pass(67_000);
    expect(requests).toHaveLength(6);
    await pass(60_000);
    expect(requests).toHaveLength(8);
  });

  it('waits while nothing gets out, and goes at once when something does', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const page = await openWindow();
    write(page, 'Red');
    await pass(60_000);
    expect(requests).toEqual([]);
    vi.stubGlobal('navigator', { onLine: true });
    fire('online');
    await pass();
    expect([words(), page.outgoing()]).toEqual([['Red'], []]);
  });

  it('does not wait out its time when Dusk is back', async () => {
    answers = [away, away, away, away];
    const page = await openWindow();
    write(page, 'Red');
    await pass(17_000);
    expect(requests).toHaveLength(4);
    vi.stubGlobal('navigator', { onLine: false });
    fire('offline');
    await pass(1_000);
    vi.stubGlobal('navigator', { onLine: true });
    fire('online');
    await pass();
    expect([requests.length, page.outgoing()]).toEqual([5, []]);
  });

  it('does not wait out its time when its machine is back', async () => {
    answers = Array(5).fill(away);
    const page = await openWindow();
    const cards = (stale: boolean) => [{ environmentId: 'studio', stale }, { environmentId: 'laptop', stale: false }, {}] as never[];
    page.noteMachines(cards(true));
    write(page, 'Red');
    await pass(38_000);
    page.noteMachines(cards(true));
    await pass(1_000);
    expect(requests).toHaveLength(5);
    page.noteMachines(cards(false));
    await pass();
    expect([requests.length, page.outgoing()]).toEqual([6, []]);
  });

  it('stays without a word when the page has to sign in, and goes out after that', async () => {
    answers = [() => refused('Not signed in', 401)];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    page.stop();
    const [message] = page.outgoing();
    expect([message.reason, message.stopped]).toEqual([undefined, undefined]);
    await pass(60_000);
    expect(requests).toHaveLength(1);
    page.startSending(() => undefined);
    await pass();
    expect([requests.length, page.outgoing()]).toEqual([2, []]);
  });

  it('goes after the one before it, and the last one closes the card', async () => {
    answers = [away];
    openCards = ['card'];
    const page = await openWindow();
    write(page, 'Red');
    write(page, 'And bold');
    write(page, 'Yes', { cardId: 'other', machine: null });
    await pass();
    expect(requests.map(({ message, markDone }) => [message, markDone])).toEqual([['Red', false], ['Yes', true]]);
    openCards = [];
    await pass(2_000);
    expect(requests.slice(2).map(({ message, markDone }) => [message, markDone])).toEqual([['Red', false], ['And bold', true]]);
    expect(page.toast.success.mock.calls.map(([said]) => said)).toEqual(['Reply sent', 'Reply sent to Studio', 'Reply sent to Studio']);
  });

  it('says what is left to do on a card that it leaves open', async () => {
    openCards = ['card'];
    const page = await openWindow();
    for (const left of [0, 1, 2]) {
      openItems = Array.from({ length: left }, (_, i) => ({ ask: `Question ${i + 1}` }));
      write(page, 'What do you mean?');
      await pass();
    }
    expect(page.toast.success.mock.calls.map(([, more]) => more?.description)).toEqual([
      'This card stays open.', '1 question is still open on this card.', '2 questions are still open on this card.',
    ]);
  });

  it('that starts an agent around midnight leads to the card of the next day, which has it too', async () => {
    const page = await openWindow();
    answers = [({ clientRequestId }) => {
      request = { press: clientRequestId, machine: 'Laptop', project: 'Shop' };
      openCards = ['card', 'tomorrow'];
      const snapshot = state();
      snapshot.cards[0].status = 'done';
      return Response.json({ ok: true, messageId: 'message-1', askSuperseded: false, snapshot });
    }];
    write(page, 'Close them');
    await pass();
    expect(page.toast.success.mock.calls).toEqual([['An agent works on it', { cardId: 'tomorrow', cardTitle: 'Alpha', description: 'On Laptop, in Shop.' }]]);
  });

  it('that starts an agent says where it works, and what became of the words when none started', async () => {
    const start: Partial<Outgoing> = { machine: null, request: { to: 'reply', message: 'Close them', options: { expectedAskMessageId: null, start: { environmentId: 'laptop', projectId: 'shop' }, tasks: ['one'] } } };
    openCards = ['card'];
    const page = await openWindow();
    answers = [({ clientRequestId }) => {
      request = { press: clientRequestId, machine: 'Laptop', project: 'Shop' };
      return taken(requests[0]);
    }];
    write(page, 'Close them', start);
    await pass();
    expect(requests[0]).toMatchObject({ cardId: 'card', to: 'reply', start: { environmentId: 'laptop', projectId: 'shop' }, tasks: ['one'] });
    // More words are a reply to it. The card stays until its tasks are done, and shows how the agent stands.
    write(page, 'And the last one', start);
    await pass();
    expect(page.toast.success.mock.calls).toEqual([
      ['An agent works on it', { cardId: 'card', cardTitle: 'Alpha', description: 'On Laptop, in Shop.' }], ['Reply sent', { cardId: 'card', cardTitle: 'Alpha' }],
    ]);
    answers = [() => refused('Laptop has no such project.'), () => refused('Look in T3 first.', 409, { mayHaveArrived: true })];
    write(page, 'Close them', start);
    await pass();
    page.take(page.outgoing()[0].id);
    write(page, 'Close them', start);
    await pass();
    expect(page.toast.error.mock.calls.map(([said]) => said)).toEqual(['Your words were not sent', 'Your words may have arrived']);
  });

  it('has arrived once the server says how the agent stands that it started, also when no answer said so', async () => {
    answers = [() => 'silence', away];
    const page = await openWindow();
    const id = write(page, 'Close them');
    write(page, 'Yes', { cardId: 'other' });
    const news = (state: string) => page.noteStarted([{ request: { press: id, state, messageId: 'message-1' } }, {}] as never[]);
    await pass();
    // While its try is under way, that one brings the answer.
    news('working');
    await pass(60_000);
    // Nobody knows yet whether T3 made the thread.
    for (const state of ['starting', 'away']) news(state);
    expect(waiting(page)).toEqual(['Close them']);
    news('answered');
    expect([waiting(page), page.arrived().map(({ messageId }) => messageId)]).toEqual([[], [`t3-${requests[1].clientRequestId}`, 'message-1']]);
  });

  it('goes to the card of the ask that stands in another card, one at a time with that one', async () => {
    answers = [away];
    const page = await openWindow();
    write(page, 'The first one', { askCardId: 'card-ask' });
    write(page, 'Yes', { askCardId: 'card-ask', request: { to: 'decide', options: { expectedAskMessageId: 'ask-1', decisions: [] } } });
    await pass();
    expect(requests.map(({ cardId, to }) => [cardId, to])).toEqual([['card-ask', 'reply']]);
    await pass(2_000);
    expect(requests.map(({ cardId, to }) => [cardId, to])).toEqual([['card-ask', 'reply'], ['card-ask', 'reply'], ['card-ask', 'decide']]);
    expect(page.toast.success.mock.calls[0]).toEqual(['Reply sent to Studio', { cardId: 'card', cardTitle: 'Alpha' }]);
  });

  it('that is refused holds back the next one for its ask, and none for another', async () => {
    answers = [() => refused('This card updated with a newer ask; refresh before replying.')];
    const page = await openWindow();
    write(page, 'Red');
    write(page, 'And bold');
    write(page, 'Thursday', { ask: 'ask-2' });
    await pass(60_000);
    expect([words(), waiting(page)]).toEqual([['Red', 'Thursday'], ['Red', 'And bold']]);
    expect(page.outgoing()[0]).toMatchObject({ stopped: true, mayHaveArrived: false, reason: 'This card updated with a newer ask; refresh before replying.' });
    expect(page.toast.error.mock.calls).toEqual([['Your reply was not sent', {
      cardId: 'card', cardTitle: 'Alpha', description: 'This card updated with a newer ask; refresh before replying.',
    }]]);
    // The page shows the newer ask, and the answer to it.
    expect(page.shown).toHaveLength(2);
    expect(page.take(page.outgoing()[0].id)).toMatchObject([{ text: 'Red' }]);
    await pass();
    expect([words(), waiting(page)]).toEqual([['Red', 'Thursday', 'And bold'], []]);
  });

  it('taken back to change it brings along what was written after it for the same ask', async () => {
    answers = [() => refused('Not now.'), () => refused('Not now.')];
    const page = await openWindow();
    write(page, 'Red');
    write(page, 'Thursday', { ask: 'ask-2' });
    write(page, 'And bold');
    write(page, 'Elsewhere', { cardId: 'other', ask: 'ask-3', request: { to: 'reply', message: 'Elsewhere', options: { expectedAskMessageId: 'ask-3' } } });
    await pass();
    expect(page.take(page.outgoing()[0].id, true)).toMatchObject([{ text: 'Red' }, { text: 'And bold' }]);
    await pass(60_000);
    // Nothing of what is in the box again went out by itself.
    expect(words()).not.toContain('And bold');
  });

  it('that got no answer was not sent all the same, once the server knows that nothing of it went out', async () => {
    answers = [() => 'broken', () => refused('The tasks on this card changed meanwhile.', 409, { mayHaveArrived: false })];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    expect(page.outgoing()).toMatchObject([{ mayHaveArrived: true, stopped: false }]);
    await pass(60_000);
    expect(page.outgoing()).toMatchObject([{ mayHaveArrived: false, stopped: true }]);
    expect(page.toast.error.mock.calls[0][0]).toBe('Your reply was not sent');
  });

  it('that may have arrived goes out again only by the person, who looked', async () => {
    answers = [away, () => refused('Check the thread first.', 409, { mayHaveArrived: true })];
    const page = await openWindow();
    write(page, 'Red');
    await pass(60_000);
    expect(requests.map(({ confirmNotDelivered }) => confirmNotDelivered)).toEqual([undefined, undefined]);
    const [{ id }] = page.outgoing();
    expect(page.toast.error.mock.calls[0][0]).toBe('Your reply may have arrived');
    page.sendAgain(id);
    page.sendAgain(id);
    await pass();
    expect(requests.slice(2)).toMatchObject([{ clientRequestId: id, confirmNotDelivered: true }]);
    expect(page.outgoing()).toEqual([]);
  });

  it.each<[string, Partial<Outgoing>]>([
    ['words', {}],
    ['a press', { request: { to: 'decide', options: { expectedAskMessageId: 'ask-1', decisions: [{ index: 0, choice: 'default' }] } } }],
  ])('says of %s how long ago that was, at each try anew', async (_, more) => {
    answers = [away, away, () => refused('You wrote “no, not yet” since then.')];
    const page = await openWindow();
    write(page, 'Yes, delete them', more);
    await pass();
    await pass(2_000);
    await pass(5_000);
    expect(requests.map(({ waitedMs }) => waitedMs)).toEqual([0, 2_000, 7_000]);
    const [{ id, stopped }] = page.outgoing();
    expect(stopped).toBe(true);
    // Whoever sends it again after they have read why it stopped means it now.
    await pass(60_000);
    page.sendAgain(id);
    await pass();
    expect(requests.slice(3)).toMatchObject([{ clientRequestId: id, waitedMs: 0 }]);
  });

  it('says so by the press when the clock was set back after the one before, which T3 has', async () => {
    answers = [taken, away, away];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    vi.setSystemTime(Date.now() - 60 * 60_000);
    write(page, 'And bold');
    await pass();
    await pass(2_000);
    expect(requests.map(({ message, waitedMs }) => [message, waitedMs])).toEqual([['Red', 0], ['And bold', 0], ['And bold', 2_000]]);
  });

  it('that was put back stands below the one that took its place, so only the last one closes the card', async () => {
    answers = [away];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    vi.setSystemTime(Date.now() - 1_000);
    const [bold] = page.take(write(page, 'And bold'));
    write(page, 'Thursday');
    expect(bold.at).toBe(page.outgoing()[1].at);
    page.putBack(bold);
    page.putBack(bold);
    expect([waiting(page), new Set(page.outgoing().map(({ at }) => at)).size]).toEqual([['Red', 'Thursday', 'And bold'], 3]);
    await pass(60_000);
    expect(requests.slice(1).map(({ message, markDone }) => [message, markDone])).toEqual([['Red', false], ['Thursday', false], ['And bold', true]]);
  });

  it('counts that look for one try, until T3 may have it again', async () => {
    const unsure = () => refused('Check the thread first.', 409, { mayHaveArrived: true });
    const notNow = () => refused('T3 is not running.', 503, { repeat: true });
    answers = [unsure, notNow, () => 'silence', unsure];
    const page = await openWindow();
    const id = write(page, 'Red');
    await pass();
    page.sendAgain(id);
    await pass(67_000);
    expect(requests.map(({ confirmNotDelivered }) => confirmNotDelivered)).toEqual([undefined, true, true, undefined]);
    expect(page.outgoing()).toMatchObject([{ stopped: true, mayHaveArrived: true }]);
    // The same when nobody heard what became of the try, because its window went away.
    answers = [() => 'silence', unsure];
    page.sendAgain(id);
    await pass();
    vi.stubGlobal('navigator', { onLine: true, locks: lockManager() });
    listeners.clear();
    await openWindow();
    await pass(250);
    expect(requests.slice(4).map(({ confirmNotDelivered }) => confirmNotDelivered)).toEqual([true, undefined]);
  });

  it('about a draft that something came after waits for the person, and then names what they saw', async () => {
    const asks = (messageId: string) => () => refused('Something happened in this thread after this draft. Nothing was sent to T3.', 409, {
      code: LATER_ACTIVITY_CODE, laterActivity: { reason: 'user', messageId, excerpt: 'Any news?', at: null },
    });
    answers = [asks('t3-later'), away, asks('t3-latest')];
    const page = await openWindow();
    const id = write(page, 'Shorter, please');
    await pass(60_000);
    expect(page.outgoing()).toMatchObject([{ stopped: true, mayHaveArrived: false, later: { messageId: 't3-later', excerpt: 'Any news?' } }]);
    page.sendAgain(id);
    // A try that goes out by itself says the same, and something newer has to be seen too.
    await pass(2_000);
    expect(requests.map(({ sendAnyway }) => sendAnyway)).toEqual([undefined, 't3-later', 't3-later']);
    expect(page.outgoing()).toMatchObject([{ stopped: true, later: { messageId: 't3-latest' } }]);
    page.sendAgain(id);
    await pass();
    expect([requests.length, requests.at(-1)!.sendAnyway, page.outgoing()]).toEqual([4, 't3-latest', []]);
    expect(new Set(requests.map(({ clientRequestId }) => clientRequestId)).size).toBe(1);
  });

  it('keeps what the person saw after the draft when it stops for something else', async () => {
    answers = [() => refused('Not now.')];
    const page = await openWindow();
    const id = write(page, 'Shorter, please', { knows: 't3-later' });
    await pass();
    page.sendAgain(id);
    await pass();
    expect([requests.map(({ sendAnyway }) => sendAnyway), page.outgoing()]).toEqual([['t3-later', 't3-later'], []]);
  });

  it('cannot be taken back in the middle of a try', async () => {
    answers = [() => 'silence'];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    const [{ id }] = page.outgoing();
    expect(page.take(id)).toEqual([]);
    await pass(60_000);
    expect(page.take(id)).toMatchObject([{ text: 'Red' }]);
    expect([page.outgoing(), entries.size]).toEqual([[], 0]);
    await pass(60_000);
    expect(requests).toHaveLength(1);
  });

  it('is not taken along with an earlier one in the middle of its own try', async () => {
    answers = [away, () => 'silence'];
    const page = await openWindow();
    write(page, 'Red');
    write(page, 'And bold');
    await pass();
    const [red] = page.take(page.outgoing()[0].id);
    await pass();
    page.putBack(red);
    expect([words(), page.take(red.id, true), waiting(page)]).toEqual([['Red', 'And bold'], [], ['Red', 'And bold']]);
  });

  it('goes on in the next page when this one went away in the middle of a try', async () => {
    answers = [() => 'silence'];
    write(await openWindow(), 'Red');
    await pass();
    // The browser drops the locks of a page that goes away.
    vi.stubGlobal('navigator', { onLine: true, locks: lockManager() });
    listeners.clear();
    vi.stubGlobal('fetch', vi.fn(fetch));
    const next = await openWindow();
    answers = [() => refused('This card is no longer open')];
    await pass(249);
    expect(requests).toHaveLength(1);
    await pass(1);
    expect(requests.map(({ clientRequestId }) => clientRequestId)).toEqual([next.outgoing()[0].id, next.outgoing()[0].id]);
    // Nobody knows what became of the first try, so the next one does not say that nothing was sent.
    expect(next.outgoing()).toMatchObject([{ stopped: true, mayHaveArrived: true }]);
  });

  it('goes out from one of two windows, and leaves both', async () => {
    let let1!: (answer: Answer) => void;
    answers = [() => new Promise<Answer>((done) => { let1 = done; })];
    const [first, second] = [await openWindow(), await openWindow()];
    write(first, 'Red');
    await pass(1_000);
    expect([waiting(second), second.underWay(second.outgoing()[0]), requests.length]).toEqual([['Red'], true, 1]);
    write(second, 'And bold');
    await pass(1_000);
    expect(requests).toHaveLength(1);
    let1(taken(requests[0]));
    await pass(1_000);
    expect([words(), first.outgoing(), second.outgoing()]).toEqual([['Red', 'And bold'], [], []]);
  });

  it('goes out from another window when the one that tries falls asleep', async () => {
    let asleep = true;
    answers = [() => new Promise<Answer>((done) => { setTimeout(() => { if (!asleep) done(away()); }, 1); })];
    const [first, second] = [await openWindow(), await openWindow()];
    write(first, 'Red');
    await pass(64_000);
    expect(requests).toHaveLength(1);
    first.stop();
    await pass(2_000);
    expect([requests.length, second.outgoing()]).toEqual([2, []]);
    asleep = false;
  });

  it('is under one ID also when two windows cannot agree', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    const [first, second] = [await openWindow(), await openWindow()];
    answers = [away];
    write(first, 'Red');
    await pass(1_000);
    expect(requests).toHaveLength(1);
    await pass(2_000);
    expect(new Set(requests.map(({ clientRequestId }) => clientRequestId)).size).toBe(1);
    expect([first.outgoing(), second.outgoing()]).toEqual([[], []]);
  });

  it('is kept in the page when the browser has no room for it', async () => {
    full = true;
    answers = [away];
    const page = await openWindow();
    write(page, 'Red');
    await pass();
    expect([page.holdsUnstored(), entries.size, waiting(page)]).toEqual([true, 0, ['Red']]);
    const leave = { preventDefault: vi.fn() };
    fire('beforeunload', leave);
    expect(leave.preventDefault).toHaveBeenCalledOnce();
    await pass(2_000);
    expect([page.holdsUnstored(), waiting(page), requests.length]).toEqual([false, [], 2]);
    fire('beforeunload', leave);
    expect(leave.preventDefault).toHaveBeenCalledOnce();
  });
});

describe('what to change about finished work', () => {
  const tell = (page: Page, message: string) => write(page, message, {
    cardId: 'finished:thread-1', title: 'The booking flow', ask: 'flow/', request: { to: 'finished', piece: 'flow', message, options: { expectedAskMessageId: 'flow', lane: 'max', attachments: [] } },
  });

  it('goes to the agent of that work until T3 has it, always under the same ID, and then that work is over', async () => {
    answers = [() => 'broken'];
    const page = await openWindow();
    tell(page, 'Bigger buttons');
    await pass(60_000);
    const { clientRequestId } = requests[0];
    const asked = { cardId: 'flow', to: 'finished', message: 'Bigger buttons', lane: 'max', attachments: [], clientRequestId };
    // Nothing of a card goes along, such as what the page took for its question
    expect([requests, page.outgoing()]).toEqual([[asked, asked], []]);
    expect(page.arrived()).toMatchObject([{ cardId: 'finished:thread-1', piece: 'flow', messageId: `t3-${clientRequestId}` }]);
    // There is no card to open, so the words name it
    expect(page.toast.success.mock.calls).toEqual([['Reply sent to Studio', { cardId: '', description: '“The booking flow”' }]]);
  });

  it('is over also when T3 does not say what it calls the message', async () => {
    answers = [() => Response.json({ ok: true, messageId: null, askSuperseded: false, snapshot: state() })];
    const page = await openWindow();
    const id = tell(page, 'Bigger buttons');
    await pass();
    expect(page.arrived()).toMatchObject([{ messageId: id, piece: 'flow' }]);
  });

  it('stops and says why when the agent has finished something newer there', async () => {
    const newer = 'The agent has finished something newer there. Nothing was sent. Look at that first.';
    answers = [() => refused(newer)];
    const page = await openWindow();
    tell(page, 'Bigger buttons');
    await pass();
    expect([page.outgoing(), page.arrived()]).toMatchObject([[{ stopped: true, mayHaveArrived: false, reason: newer }], []]);
    expect(page.toast.error.mock.calls).toEqual([['Your reply was not sent', { cardId: '', description: `“The booking flow”: ${newer}` }]]);
  });
});

describe('words handled on the card itself', () => {
  it('announces the move with Undo and leaves arrived empty when no agent started', async () => {
    const movedCard = {
      id: 'due-1', title: '2 tasks due', workspace: 'w', kind: 'tracker_triage', status: 'snoozed', snoozedUntil: '2026-01-05T09:00:00.000Z', threadId: null,
      summary: 'NOR-1', items: [], metadata: { trackerItemIds: ['t-1'] },
    };
    const back = { id: 'due-1', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null, expectedStatus: 'snoozed', expectedSnoozedUntil: '2026-01-05T09:00:00.000Z', expectedResolutionNote: null };
    answers = [() => Response.json({
      ok: true, messageId: null, askSuperseded: false, moved: { back, priority: null },
      snapshot: { ...state(), cards: [movedCard], trackers: [{ id: 't-1', source: 'linear', workspace: 'w' }] },
    })];
    const page = await openWindow();
    write(page, 'defer until Monday', {
      cardId: 'due-1', title: '2 tasks due', machine: null, ask: page.NO_ASK,
      request: { to: 'reply', message: 'defer until Monday', options: { expectedAskMessageId: null } },
    });
    await pass();
    expect([page.outgoing(), page.arrived()]).toEqual([[], []]);
    expect(page.sayMoved).toHaveBeenCalledWith(movedCard, { back, priority: null }, expect.anything(), expect.any(Function), 'The tasks stay as they are in Linear.');

    // When an agent also started on the rest, `besides` names its machine and project.
    const movedWithAgent = { ...movedCard, id: 'due-2', request: { machine: 'Laptop', project: 'Shop' } };
    answers = [() => Response.json({
      ok: true, messageId: 't3-both', askSuperseded: false, moved: { back, priority: null },
      snapshot: { ...state(), cards: [movedWithAgent], trackers: [{ id: 't-1', source: 'linear', workspace: 'w' }] },
    })];
    write(page, 'fix one, then hide this', {
      cardId: 'due-2', title: '2 tasks due', machine: null, ask: page.NO_ASK,
      request: { to: 'reply', message: 'fix one, then hide this', options: { expectedAskMessageId: null } },
    });
    await pass();
    expect(page.sayMoved).toHaveBeenLastCalledWith(movedWithAgent, { back, priority: null }, expect.anything(), expect.any(Function), 'An agent works on the rest, on Laptop in Shop.');

    // Finding 6 & 7: when no agent started and the card did not stay moved (unchanged or already undone), besides passes undefined.
    const reopenedCard = { ...movedCard, id: 'due-3', status: 'open', snoozedUntil: null };
    answers = [
      () => Response.json({
        ok: true, messageId: null, askSuperseded: false, moved: { back: null, priority: null },
        snapshot: { ...state(), cards: [reopenedCard], trackers: [{ id: 't-1', source: 'linear', workspace: 'w' }] },
      }),
      () => Response.json({
        ok: true, messageId: null, askSuperseded: false, moved: { back, priority: null },
        snapshot: { ...state(), cards: [reopenedCard], trackers: [{ id: 't-1', source: 'linear', workspace: 'w' }] },
      }),
    ];
    write(page, 'defer until earlier', {
      cardId: 'due-3', title: '2 tasks due', machine: null, ask: page.NO_ASK,
      request: { to: 'reply', message: 'defer until earlier', options: { expectedAskMessageId: null } },
    });
    await pass();
    expect(page.sayMoved).toHaveBeenLastCalledWith(reopenedCard, { back: null, priority: null }, expect.anything(), expect.any(Function), undefined);
    write(page, 'defer until Monday', {
      cardId: 'due-3', title: '2 tasks due', machine: null, ask: page.NO_ASK,
      request: { to: 'reply', message: 'defer until Monday', options: { expectedAskMessageId: null } },
    });
    await pass();
    expect(page.sayMoved).toHaveBeenLastCalledWith(reopenedCard, { back, priority: null }, expect.anything(), expect.any(Function), undefined);
  });

  it('says "Your words were not sent" when a NO_ASK message stops without options.start', async () => {
    const reason = 'This needs an agent, and no computer can start one now.';
    answers = [() => refused(reason, 409, { needsEdit: true })];
    const page = await openWindow();
    write(page, 'fix this task', {
      cardId: 'due-1', title: '2 tasks due', machine: null, ask: page.NO_ASK,
      request: { to: 'reply', message: 'fix this task', options: { expectedAskMessageId: null } },
    });
    await pass();
    expect(page.toast.error.mock.calls).toEqual([['Your words were not sent', { cardId: 'due-1', cardTitle: '2 tasks due', description: reason }]]);
  });
});
