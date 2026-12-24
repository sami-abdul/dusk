import type { FoundWorkstream, WorkGroup, WorkstreamChange, WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';

/** Made-up work, and a server that keeps it, for the tests of whatever shows found workstreams. */

export const group = (id: string, name: string, more: Partial<WorkGroup> = {}): WorkGroup =>
  ({ id, name, hidden: false, loose: { tasks: 0, pullRequests: 0 }, ...more });

export const workstream = (id: string, groupId: string, name: string, more: Partial<FoundWorkstream> = {}): FoundWorkstream => ({
  id, groupId, name, namedBy: 'plan', about: null, pinned: false, hidden: false, standing: 'moving', status: null, next: null,
  waitsOn: [], asks: 0, askCards: [], counts: { threads: 0, tasks: 0, pullRequests: 0 }, places: [], movedAt: null, ...more,
});

/** Two groups with four workstreams, sorted by a plan, unless told otherwise. */
export function foundWork({ finding, ...more }: Omit<Partial<WorkstreamsAnswer>, 'finding'> & { finding?: Partial<WorkstreamsAnswer['finding']> } = {}): WorkstreamsAnswer {
  return {
    groups: [group('g1', 'Northwind'), group('g2', 'Studio')],
    workstreams: [
      workstream('w1', 'g1', 'Online store', { counts: { threads: 12, tasks: 6, pullRequests: 4 } }),
      workstream('w2', 'g1', 'Billing', { counts: { threads: 1, tasks: 0, pullRequests: 1 } }),
      workstream('w3', 'g2', 'Website relaunch', { counts: { threads: 3, tasks: 2, pullRequests: 0 } }),
      workstream('w4', 'g2', 'Hiring'),
    ],
    finding: { state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null, foundAt: '2026-12-20T10:00:00.000Z', missing: [], ...finding },
    tools: { configured: ['github'], syncedAt: null, unavailable: [] },
    unsorted: 0,
    ...more,
  };
}

/** Answers the calls about found workstreams from a list of its own, and changes that as the real one does. */
export function workServer(start: WorkstreamsAnswer = foundWork()) {
  const server = {
    list: start,
    /** What came in, such as `PATCH w1 {"name":"Shipping"}`. */
    asked: [] as string[],
    /** Given in place of the next answers: a refusal with its words. */
    refusals: [] as { status: number; error: string }[],
    before: null as WorkstreamsAnswer | null,
    /** What a look does. Nothing, unless told otherwise. */
    look: (list: WorkstreamsAnswer) => list,
  };
  const only = (list: WorkstreamsAnswer): WorkstreamsAnswer => list;
  const changed = (next: WorkstreamsAnswer, undo = true): WorkstreamsChanged => {
    server.before = server.list;
    server.list = only(next);
    return { ...server.list, ...(undo ? { undo: 'back' } : {}) };
  };
  const answer = (method: string, path: string, body: Record<string, unknown>): { status: number; body: unknown } => {
    const { list } = server;
    server.asked.push([method, path, ...(Object.keys(body).length ? [JSON.stringify(body)] : [])].join(' ').replace('  ', ' '));
    const refused = server.refusals.shift();
    if (refused) return { status: refused.status, body: { ok: false, error: refused.error } };
    const say = (next: WorkstreamsChanged | WorkstreamsAnswer) => ({ status: 200, body: next });
    if (method === 'GET') return say(list);
    if (path === 'find') return say(changed(server.look(list), false));
    if (path === 'undo') return say(changed(server.before ?? list, false));
    const id = path.split('/').find((part) => part !== 'groups' && part !== 'merge')!;
    if (path.startsWith('groups/')) return say(changed({ ...list, groups: list.groups.map((one) => (one.id === id ? { ...one, ...body } : one)) }));
    if (path.endsWith('/merge')) return say(changed({ ...list, workstreams: list.workstreams.filter((one) => one.id !== id) }));
    const { newGroup, ...rest } = body as WorkstreamChange;
    const made = newGroup ? [group('g-new', newGroup)] : [];
    const change = { ...rest, ...(newGroup ? { groupId: 'g-new' } : {}) } as Partial<FoundWorkstream>;
    return say(changed({ ...list, groups: [...list.groups, ...made], workstreams: list.workstreams.map((one) => (one.id === id ? { ...one, ...change } : one)) }));
  };
  /** Null for a call about something else. */
  const handle = (url: string, method = 'GET', body?: string | null) => {
    const [, path] = /^\/api\/workstreams(?:\/(.*))?$/.exec(url) ?? [undefined, null];
    return path === null ? null : answer(method, path ?? '', body ? JSON.parse(body) : {});
  };
  return Object.assign(server, { handle });
}
