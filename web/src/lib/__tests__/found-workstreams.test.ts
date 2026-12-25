import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeWorkGroup, changeWorkstream, dismissWorkstream, findWorkstreams, makeWorkGroup, mergeWorkstream, movePlace, readFoundWorkstream,
  readFoundWorkstreams, readToolsNow, readWorkGroup, restoreWorkstream, undoWorkstreams,
} from '@/lib/found-workstreams-api';
import { startManagedSseStream, subscribeMaintenance, subscribeWorkstreamsFound, type EventSourceLike } from '@/lib/live-events';
import type { WorkstreamsAnswer } from '@/lib/types';

const list: WorkstreamsAnswer = {
  groups: [{ id: 'work', name: 'Work', hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, askCards: [], nextNeeded: null, thenNeeded: [] }],
  workstreams: [],
  dismissed: [],
  finding: { state: 'never', by: null, plan: null, reason: null, note: null, foundAt: null, unread: true, missing: [] },
  tools: { configured: [], unavailable: [], syncedAt: null },
  unsorted: 0,
};

describe('the calls for found workstreams', () => {
  const http = vi.fn<typeof fetch>();
  beforeEach(() => {
    http.mockImplementation(async () => Response.json(list));
    vi.stubGlobal('fetch', http);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    http.mockReset();
  });
  const sent = () => {
    const [url, init] = http.mock.calls.at(-1)!;
    return [init?.method ?? 'GET', url, init?.body ? JSON.parse(String(init.body)) : undefined];
  };

  it('go to their own addresses, with IDs that may hold any character', async () => {
    expect(await readFoundWorkstreams()).toEqual(list);
    expect(sent()).toEqual(['GET', '/api/workstreams', undefined]);
    await findWorkstreams();
    expect(sent()).toEqual(['POST', '/api/workstreams/find', {}]);
    await readToolsNow();
    expect(sent()).toEqual(['POST', '/api/workstreams/tracker/refresh', {}]);
    await changeWorkstream('a/b', { name: null, pinned: true });
    expect(sent()).toEqual(['PATCH', '/api/workstreams/a%2Fb', { name: null, pinned: true }]);
    await dismissWorkstream('a', { why: 'duplicate', of: 'b' });
    expect(sent()).toEqual(['POST', '/api/workstreams/a/dismiss', { why: 'duplicate', of: 'b' }]);
    await restoreWorkstream('a');
    expect(sent()).toEqual(['POST', '/api/workstreams/a/restore', {}]);
    await mergeWorkstream('a', 'b');
    expect(sent()).toEqual(['POST', '/api/workstreams/a/merge', { into: 'b' }]);
    await movePlace('repo:x/y', { newName: 'Billing', groupId: 'work' });
    expect(sent()).toEqual(['PATCH', '/api/workstreams/places/repo%3Ax%2Fy', { newName: 'Billing', groupId: 'work' }]);
    await makeWorkGroup('Northwind');
    expect(sent()).toEqual(['POST', '/api/workstreams/groups', { name: 'Northwind' }]);
    await changeWorkGroup('work', { hidden: true });
    expect(sent()).toEqual(['PATCH', '/api/workstreams/groups/work', { hidden: true }]);
    http.mockResolvedValueOnce(Response.json({ ...list.groups[0], waits: [], tasks: [], pullRequests: [] }));
    expect(await readWorkGroup('work')).toMatchObject({ name: 'Work', tasks: [] });
    expect(sent()).toEqual(['GET', '/api/workstreams/groups/work', undefined]);
    await undoWorkstreams('u1');
    expect(sent()).toEqual(['POST', '/api/workstreams/undo', { undo: 'u1' }]);
  });

  it('throw the reason of a refused change, and never pass on half an answer', async () => {
    http.mockResolvedValueOnce(Response.json({ error: 'Type a name first.' }, { status: 400 }));
    await expect(makeWorkGroup(' ')).rejects.toThrow('Type a name first.');
    http.mockResolvedValueOnce(Response.json({ groups: [] }));
    await expect(readFoundWorkstreams()).rejects.toThrow('Incomplete answer');
    const { tools: _tools, ...withoutTools } = list;
    http.mockResolvedValueOnce(Response.json(withoutTools));
    await expect(readFoundWorkstreams()).rejects.toThrow('Incomplete answer');
    http.mockResolvedValueOnce(Response.json({ id: 'other', waits: [], tasks: [], pullRequests: [] }));
    await expect(readFoundWorkstream('one')).rejects.toThrow('Incomplete answer');
    http.mockResolvedValueOnce(Response.json({ id: 'one', tasks: [], pullRequests: [] }));
    await expect(readFoundWorkstream('one')).rejects.toThrow('Incomplete answer');
  });
});

describe('news of the found list and of the chat with the maintenance agent', () => {
  class Source implements EventSourceLike {
    readyState = 1;
    onopen: EventSourceLike['onopen'] = null;
    onmessage: EventSourceLike['onmessage'] = null;
    onerror: EventSourceLike['onerror'] = null;
    readonly listeners = new Map<string, EventListener>();
    addEventListener(type: string, listener: EventListener) { this.listeners.set(type, listener); }
    close() { this.readyState = 2; }
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([['workstreams_found', subscribeWorkstreamsFound], ['maintenance', subscribeMaintenance]])('comes with each change, and each time the stream opens, since a change before that reached nobody: %s', async (event, subscribe) => {
    const sources: Source[] = [];
    const heard = vi.fn();
    const unsubscribe = subscribe(heard);
    const { stop } = startManagedSseStream({
      createEventSource: () => sources[sources.push(new Source()) - 1],
      onState: () => true, onFetchSnapshot: () => {}, onDisconnectedChange: () => {},
    });
    await vi.advanceTimersByTimeAsync(0);
    sources[0].onopen?.({} as Event);
    expect(heard).toHaveBeenCalledTimes(1);
    sources[0].listeners.get(event)?.({ data: '{}' } as MessageEvent);
    expect(heard).toHaveBeenCalledTimes(2);

    sources[0].onerror?.({} as Event);
    await vi.advanceTimersByTimeAsync(3_000);
    sources[1].onopen?.({} as Event);
    expect(heard).toHaveBeenCalledTimes(3);

    unsubscribe();
    sources[1].listeners.get(event)?.({ data: '{}' } as MessageEvent);
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
  });
});
