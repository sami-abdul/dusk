import { changesBetween, keepUnchanged } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, isValidDashboardSnapshot } from '@/lib/api';
import { forgetState, newestState, noteState } from '@/lib/known-state';
import { startManagedSseStream, type EventSourceLike } from '@/lib/live-events';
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
const changes = (before: DashboardSnapshot, after: DashboardSnapshot) => changesBetween(before, keepUnchanged(before, after));
const titles = (shown: unknown) => (shown as DashboardSnapshot).cards.map(({ title }) => title);

beforeEach(forgetState);
afterEach(() => { vi.unstubAllGlobals(); });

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
    expect(titles(newestState())).toEqual(['b']);
  });
});

describe('the live stream', () => {
  class Source implements EventSourceLike {
    readyState = 1;
    onopen = null;
    onmessage = null;
    onerror = null;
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

  function open() {
    sources = [];
    shown = [];
    disconnected = [];
    stop = startManagedSseStream({
      createEventSource: (url) => sources[sources.push(new Source(url)) - 1],
      knownState: newestState,
      onState: (next) => {
        if (!isValidDashboardSnapshot(next)) return false;
        noteState(next);
        shown.push(next);
        return true;
      },
      onFetchSnapshot: () => {},
      onDisconnectedChange: (value) => disconnected.push(value),
    });
  }
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('leads on from the state the page has, one change after the other', () => {
    const [first, second, third] = [state(1, ['a', 'b']), state(2, ['a', 'x', 'b']), state(3, ['b'])];
    noteState(first);
    open();
    expect(sources[0].url).toBe('/api/events?changes=1&since=boot%3A1');
    sources[0].emit('changes', changes(first, second));
    sources[0].emit('changes', changes(shown[0], third));
    expect(shown.map(titles)).toEqual([['a', 'x', 'b'], ['b']]);
    expect(shown[0].cards[0]).toBe(first.cards[0]);
    expect(shown[1].cards[0]).toBe(first.cards[1]);
  });

  it('leads on from its own last state, not from a newer one an answer brought', () => {
    const [first, second, third] = [state(1, ['a']), state(2, ['a', 'b']), state(3, ['a', 'b', 'c'])];
    noteState(first);
    open();
    noteState(second);
    sources[0].emit('changes', changes(first, third));
    expect(shown.map(titles)).toEqual([['a', 'b', 'c']]);
    expect(sources).toHaveLength(1);
  });

  it('asks for the whole state when the page has none, and when a change does not lead on from what it has', () => {
    open();
    expect(sources[0].url).toBe('/api/events?changes=1');
    sources[0].emit('snapshot', state(1, ['a']));
    sources[0].emit('changes', changes(state(7, ['x']), state(8, ['y'])));
    expect(sources).toHaveLength(2);
    expect(sources[0].readyState).toBe(2);
    expect(sources[1].url).toBe('/api/events?changes=1');
    sources[1].emit('snapshot', state(8, ['y']));
    expect(shown.map(titles)).toEqual([['a'], ['y']]);
  });

  it('goes on when the browser connected again by itself, which names the first state again', () => {
    const [first, second, third] = [state(1, ['a']), state(2, ['a', 'b']), state(3, ['c'])];
    noteState(first);
    open();
    sources[0].emit('changes', changes(first, second));
    sources[0].emit('changes', changes(first, third));
    expect(shown.map(titles)).toEqual([['a', 'b'], ['c']]);
    expect(sources).toHaveLength(1);
  });

  it('keeps the last state when a message cannot be read, and goes on from it', () => {
    const [first, second] = [state(1, ['a']), state(2, ['a', 'b'])];
    noteState(first);
    open();
    sources[0].emit('changes', '{"from":');
    expect(disconnected.at(-1)).toBe(true);
    sources[0].emit('changes', changes(first, second));
    expect(disconnected.at(-1)).toBe(false);
    expect(shown.map(titles)).toEqual([['a', 'b']]);
  });

  it('connects again from the newest state after it went silent', () => {
    noteState(state(1, ['a']));
    open();
    sources[0].emit('changes', changes(state(1, ['a']), state(2, ['b'])));
    vi.advanceTimersByTime(36_000);
    expect(sources.map(({ url }) => url)).toEqual(['/api/events?changes=1&since=boot%3A1', '/api/events?changes=1&since=boot%3A2']);
  });
});
