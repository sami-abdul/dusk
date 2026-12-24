import { StateLog, stateName } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isValidDashboardSnapshot } from '@/lib/api';
import { forgetState, newestState, noteState } from '@/lib/known-state';
import { startManagedSseStream, subscribeTimelineUpdated, type EventSourceLike, type ManagedSseStreamOptions } from '@/lib/live-events';
import { pr11Api } from '@/lib/pr11-api';
import type { DashboardSnapshot } from '@/lib/types';

const card = (title: string) => ({ id: title[0], title, workspace: 'work', kind: 'decision', status: 'open', summary: '', items: [], metadata: {} });

function state(snapshotSeq: number, titles: string[], serverBootId = 'boot'): DashboardSnapshot {
  return {
    serverBootId, snapshotSeq, syncedAt: '2026-01-01T00:00:00Z', counts: { needsYou: titles.length }, cards: titles.map(card),
    workspaces: [{ id: 'work', label: 'Work' }], workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [],
    rules: [], recentAudit: [], pushStatus: {}, voiceStatus: {},
  } as unknown as DashboardSnapshot;
}
/** What the server sends a page that has `before`, once `after` is true. */
function changes(before: DashboardSnapshot, after: DashboardSnapshot) {
  const log = new StateLog<DashboardSnapshot>();
  log.settle(before);
  log.settle(after);
  return log.since(stateName(before));
}
const titles = (shown: unknown) => (shown as DashboardSnapshot).cards.map(({ title }) => title);

beforeEach(forgetState);
afterEach(() => { vi.unstubAllGlobals(); });

/** What a page asks for. It also says for how long the person has had it open, in milliseconds. */
const asked = (url: string) => {
  expect(url).toMatch(/&open=\d+$/);
  return url.replace(/&open=\d+$/, '');
};

describe('answers', () => {
  const http = vi.fn<typeof fetch>();
  beforeEach(() => {
    http.mockReset();
    vi.stubGlobal('fetch', http);
  });
  const named = (call: number) => new Headers(http.mock.calls[call][1]?.headers).get('x-state');

  it('are asked for by the name of the state the page has, and come out whole', async () => {
    const [first, second] = [state(1, ['a', 'b']), state(2, ['a', 'b, changed'])];
    http.mockResolvedValueOnce(Response.json(first));
    http.mockResolvedValueOnce(Response.json({ ok: true, snapshot: changes(first, second) }));
    const had = await apiFetch<DashboardSnapshot>('/api/snapshot');
    const answer = await apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>('/api/cards/b/status', { method: 'POST', body: '{}' });
    expect([named(0), named(1)]).toEqual(['none', 'boot:1']);
    expect(answer).toEqual({ ok: true, snapshot: second });
    expect(isValidDashboardSnapshot(answer.snapshot)).toBe(true);
    expect(answer.snapshot.cards[0]).toBe(had.cards[0]);
    expect(newestState()).toBe(answer.snapshot);
  });

  it('hold only what changed for a press that T3 answers too', async () => {
    const [first, second] = [state(1, ['a', 'b']), state(2, ['a', 'b, changed'])];
    noteState(first);
    http.mockResolvedValueOnce(Response.json({ ok: true, snapshot: changes(first, second) }));
    const { snapshot } = await pr11Api.configureThreadWithEffort('thread', 'provider', 'model');
    expect([named(0), snapshot]).toEqual(['boot:1', second]);
    expect(newestState()).toBe(snapshot);
  });

  it('say of each part that it came, and that they were called off', async () => {
    const [first, ...rest] = JSON.stringify(state(1, ['a', 'ü'])).split('ü');
    let send!: ReadableStreamDefaultController<Uint8Array>;
    const answer = () => new Response(new ReadableStream({ start: (on) => { send = on; } }));
    const sent = async (text: string) => {
      send.enqueue(new TextEncoder().encode(text));
      await new Promise((resolve) => setTimeout(resolve));
      return comes.mock.calls.length;
    };
    const comes = vi.fn();
    http.mockImplementation(async () => answer());
    const whole = apiFetch<DashboardSnapshot>('/api/snapshot', undefined, comes);
    await vi.waitFor(() => expect(comes).toHaveBeenCalledTimes(1));
    expect([await sent(first), await sent('ü'), await sent(rest.join('ü'))]).toEqual([2, 3, 4]);
    send.close();
    expect(titles(await whole)).toEqual(['a', 'ü']);

    const off = apiFetch('/api/snapshot', undefined, comes);
    await vi.waitFor(() => expect(comes).toHaveBeenCalledTimes(5));
    send.error(new DOMException('', 'AbortError'));
    await expect(off).rejects.toHaveProperty('name', 'AbortError');
  });

  it('lead on from the state the page had when it asked, though a newer one came meanwhile', async () => {
    const [first, second, third] = [state(1, ['a']), state(2, ['a', 'b']), state(3, ['a', 'b', 'c'])];
    noteState(first);
    http.mockImplementationOnce(async () => {
      noteState(second);
      return Response.json({ ok: true, snapshot: changes(first, third) });
    });
    const { snapshot } = await apiFetch<{ snapshot: DashboardSnapshot }>('/api/sync', { method: 'POST' });
    expect(titles(snapshot)).toEqual(['a', 'b', 'c']);
  });

  it('stay as they are when they hold no state', async () => {
    http.mockResolvedValueOnce(Response.json({ ok: true, from: 'a', items: [1] }));
    expect(await apiFetch('/api/rules')).toEqual({ ok: true, from: 'a', items: [1] });
    expect(newestState()).toBeNull();
  });

  it('do not take the page back to an older state', () => {
    noteState(state(5, ['a']));
    noteState(state(4, ['old']));
    expect(newestState()?.snapshotSeq).toBe(5);
    noteState(state(1, ['b'], 'started again'));
    noteState(state(6, ['late']));
    expect(titles(newestState())).toEqual(['b']);
    // What the live stream brings is always of the server that runs now
    noteState(state(7, ['c']), true);
    expect(titles(newestState())).toEqual(['c']);
  });
});

describe('the live stream', () => {
  class Source implements EventSourceLike {
    readyState = 1;
    onopen = null;
    onmessage = null;
    onerror: (() => void) | null = null;
    private readonly listeners = new Map<string, EventListener>();
    constructor(readonly url: string) {}
    addEventListener(type: string, listener: EventListener) { this.listeners.set(type, listener); }
    close() { this.readyState = 2; }
    emit(type: string, data: unknown) {
      this.listeners.get(type)?.({ data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent);
    }
  }
  let sources: Source[];
  let shown: DashboardSnapshot[];
  let disconnected: boolean[];
  let stop: () => void;
  /** Loads the state, as the page does before each connection. */
  let load: ManagedSseStreamOptions['onFetchSnapshot'];

  async function open() {
    sources = [];
    shown = [];
    disconnected = [];
    ({ stop } = startManagedSseStream({
      createEventSource: (url) => sources[sources.push(new Source(url)) - 1],
      knownState: newestState,
      onState: (next) => {
        if (!isValidDashboardSnapshot(next)) return false;
        noteState(next);
        shown.push(next);
        return true;
      },
      onFetchSnapshot: (...how) => load(...how),
      onDisconnectedChange: (value) => disconnected.push(value),
    }));
    await vi.advanceTimersByTimeAsync(0);
  }
  beforeEach(() => {
    vi.useFakeTimers();
    load = () => {};
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('leads on from the state the page has, one change after the other', async () => {
    const [first, second, third] = [state(1, ['a', 'b']), state(2, ['a', 'x', 'b']), state(3, ['b'])];
    load = () => noteState(first);
    await open();
    expect(asked(sources[0].url)).toBe('/api/events?changes=1&since=boot%3A1');
    sources[0].emit('changes', changes(first, second));
    sources[0].emit('changes', changes(shown[0], third));
    expect(shown.map(titles)).toEqual([['a', 'x', 'b'], ['b']]);
    expect(shown[0].cards[0]).toBe(first.cards[0]);
    expect(shown[1].cards[0]).toBe(first.cards[1]);
  });

  it('leads on from its own last state, not from a newer one an answer brought', async () => {
    const [first, second, third] = [state(1, ['a']), state(2, ['a', 'b']), state(3, ['a', 'b', 'c'])];
    noteState(first);
    await open();
    noteState(second);
    sources[0].emit('changes', changes(first, third));
    expect(shown.map(titles)).toEqual([['a', 'b', 'c']]);
    expect(sources).toHaveLength(1);
  });

  it('asks for the whole state when the page has none, and when a change does not lead on from what it has', async () => {
    await open();
    expect(asked(sources[0].url)).toBe('/api/events?changes=1');
    sources[0].emit('snapshot', state(1, ['a']));
    sources[0].emit('changes', changes(state(7, ['x']), state(8, ['y'])));
    expect(sources).toHaveLength(2);
    expect(sources[0].readyState).toBe(2);
    expect(asked(sources[1].url)).toBe('/api/events?changes=1');
    sources[1].emit('snapshot', state(8, ['y']));
    expect(shown.map(titles)).toEqual([['a'], ['y']]);
  });

  it('goes on from a state that the page could not take, and connects no more for that', async () => {
    const broken = (seq: number) => ({ ...state(seq, ['a']), workspaces: undefined }) as unknown as DashboardSnapshot;
    await open();
    sources[0].emit('snapshot', broken(1));
    sources[0].emit('changes', changes(broken(1), broken(2)));
    expect(shown).toEqual([]);
    sources[0].emit('changes', changes(broken(2), state(3, ['a', 'b'])));
    expect([sources.length, shown.map(titles)]).toEqual([1, [['a', 'b']]]);
  });

  it('waits as long as more of the state comes, and leads on from it', async () => {
    let loaded!: () => void;
    let comes!: () => void;
    load = (part) => {
      comes = part;
      return new Promise((resolve) => { loaded = resolve; });
    };
    await open();
    await vi.advanceTimersByTimeAsync(2_000);
    for (let parts = 0; parts < 4; parts++) {
      comes();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(sources).toHaveLength(0);
    noteState(state(1, ['a']));
    loaded();
    await vi.advanceTimersByTimeAsync(0);
    expect(sources.map(({ url }) => asked(url))).toEqual(['/api/events?changes=1&since=boot%3A1']);
  });

  it('opens without a state that got stuck on its way, and calls that one off before it loads another', async () => {
    const signals: AbortSignal[] = [];
    load = (comes, signal) => {
      signals.push(signal);
      comes();
      return new Promise(() => {});
    };
    const off = () => signals.map(({ aborted }) => aborted);
    await open();
    await vi.advanceTimersByTimeAsync(34_000);
    expect(sources).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([sources.length, off()]).toEqual([1, [false]]);
    sources[0].onerror?.();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(off()).toEqual([true, false]);
    stop();
    expect(off()).toEqual([true, true]);
  });

  it('does not wait for a state without an answer, and opens once', async () => {
    let loaded!: () => void;
    load = () => new Promise((resolve) => { loaded = resolve; });
    await open();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(sources).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(sources.map(({ url }) => asked(url))).toEqual(['/api/events?changes=1']);
    noteState(state(1, ['a']));
    loaded();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sources).toHaveLength(1);
  });

  it('calls the answer off that began too late once the stream has brought the state', async () => {
    let answer!: AbortSignal;
    load = (_, signal) => { answer = signal; return new Promise(() => {}); };
    await open();
    await vi.advanceTimersByTimeAsync(3_000);
    expect([sources.length, answer.aborted]).toEqual([1, false]);
    sources[0].emit('snapshot', state(1, ['a']));
    expect([shown.map(titles), answer.aborted]).toEqual([[['a']], true]);
  });

  it('does not open when the page left while the state loads', async () => {
    let loaded!: () => void;
    load = () => new Promise((resolve) => { loaded = resolve; });
    await open();
    stop();
    loaded();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sources).toHaveLength(0);
  });

  it('keeps the last state when a message cannot be read, and goes on from it', async () => {
    const [first, second] = [state(1, ['a']), state(2, ['a', 'b'])];
    noteState(first);
    await open();
    sources[0].emit('changes', '{"from":');
    expect(disconnected.at(-1)).toBe(true);
    sources[0].emit('changes', changes(first, second));
    expect(disconnected.at(-1)).toBe(false);
    expect(shown.map(titles)).toEqual([['a', 'b']]);
  });

  it.each([['went silent', () => vi.advanceTimersByTimeAsync(36_000)], ['ended', async () => {
    sources[0].onerror?.();
    expect(sources[0].readyState).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000);
  }]])('loads what it missed after it %s, and leads on from there', async (_what, away) => {
    noteState(state(1, ['a']));
    await open();
    sources[0].emit('changes', changes(state(1, ['a']), state(2, ['b'])));
    load = () => noteState(state(7, ['c']));
    await away();
    expect(disconnected.at(-1)).toBe(true);
    expect(sources.map(({ url }) => asked(url))).toEqual(['/api/events?changes=1&since=boot%3A1', '/api/events?changes=1&since=boot%3A7']);
    sources[1].emit('changes', changes(state(7, ['c']), state(8, ['c', 'd'])));
    expect(titles(shown.at(-1)!)).toEqual(['c', 'd']);
    expect(disconnected.at(-1)).toBe(false);
  });

  it('has an open conversation read again once it is there, as nobody said what changed before', async () => {
    const news = vi.fn();
    const off = subscribeTimelineUpdated(news);
    await open();
    for (const source of [0, 1]) {
      expect(news).toHaveBeenCalledTimes(source);
      sources[source].emit('snapshot', state(1, ['a']));
      sources[source].emit('heartbeat', '');
      expect(news).toHaveBeenCalledTimes(source + 1);
      expect(news).toHaveBeenLastCalledWith(expect.objectContaining({ threadIds: [], dbChanged: true }));
      sources[source].onerror?.();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    off();
  });

  it('tries less often while the server is away, and at once as often again after it was back', async () => {
    await open();
    const tries = async (ms: number) => {
      const before = sources.length;
      sources.at(-1)!.onerror?.();
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(sources).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(sources).toHaveLength(before + 1);
    };
    for (const ms of [2_000, 3_200, 5_120]) await tries(ms);
    sources.at(-1)!.emit('snapshot', state(1, ['a']));
    await tries(2_000);
  });
});
