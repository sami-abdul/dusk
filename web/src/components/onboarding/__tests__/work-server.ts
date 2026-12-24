import { answer, group, row } from '@/lib/__tests__/work-builders';
import type { DismissedWorkstream, FoundWorkstream, WorkGroup, WorkstreamChange, WorkstreamDismiss, WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';

/** Made-up work for the tests of setup, and a server that keeps what a person changes in it. */

/** Two groups with four workstreams, sorted by a plan, unless told otherwise. */
export function foundWork({ finding, ...more }: Omit<Partial<WorkstreamsAnswer>, 'finding'> & { finding?: Partial<WorkstreamsAnswer['finding']> } = {}): WorkstreamsAnswer {
  const list = answer([group('g1', 'Northwind'), group('g2', 'Studio')], [
    row('w1', 'g1', { name: 'Online store', counts: { threads: 12, tasks: 6, pullRequests: 4 } }),
    row('w2', 'g1', { name: 'Billing', counts: { threads: 1, tasks: 0, pullRequests: 1 } }),
    row('w3', 'g2', { name: 'Website relaunch', counts: { threads: 3, tasks: 2, pullRequests: 0 } }),
    row('w4', 'g2', { name: 'Hiring', counts: { threads: 0, tasks: 0, pullRequests: 0 } }),
  ]);
  return { ...list, finding: { ...list.finding, ...finding }, ...more };
}

export const dismissed = (id: string, groupId: string, name: string, more: Partial<DismissedWorkstream> = {}): DismissedWorkstream =>
  ({ id, groupId, name, why: 'out_of_date', of: null, at: '2026-12-20T10:00:00.000Z', ...more });

/** Answers the calls about found workstreams from a list of its own, and changes that as the real one does. */
export function workServer(start: WorkstreamsAnswer = foundWork()) {
  const server = {
    list: start,
    /** What came in, such as `PATCH w1 {"name":"Shipping"}`. */
    asked: [] as string[],
    /** Given in place of the next answers: a refusal with its words. One `ofChange` lets a read pass. */
    refusals: [] as { status: number; error: string; ofChange?: true }[],
    before: null as WorkstreamsAnswer | null,
    /** What a look does. Nothing, unless told otherwise. */
    look: (list: WorkstreamsAnswer) => list,
  };
  /** Dismissed ones as they were. */
  const away = new Map<string, FoundWorkstream>();
  const changed = (next: WorkstreamsAnswer, undo = true): WorkstreamsChanged => {
    server.before = server.list;
    server.list = next;
    return { ...server.list, ...(undo ? { undo: 'back' } : {}) };
  };
  const reply = (method: string, path: string, body: Record<string, unknown>): { status: number; body: unknown } => {
    const { list } = server;
    server.asked.push([method, path, Object.keys(body).length ? JSON.stringify(body) : ''].filter(Boolean).join(' '));
    const [refused] = method === 'GET' && server.refusals[0]?.ofChange ? [] : server.refusals.splice(0, 1);
    if (refused) return { status: refused.status, body: { ok: false, error: refused.error } };
    const say = (next: WorkstreamsChanged | WorkstreamsAnswer) => ({ status: 200, body: next });
    /** Another text is stored than the one that the person saw, and theirs is not that one either. */
    const isOther = (stored: string | null = null) => 'contextWas' in body && ![body.contextWas, body.context].includes(stored);
    const OTHER = { status: 409, body: { ok: false, error: 'Another window changed this text while you wrote. Yours was not saved.' } };
    if (method === 'GET') return say(list);
    if (path === 'find') return say(changed(server.look(list), false));
    if (path === 'undo') return say(changed(server.before ?? list, false));
    const id = path.split('/').find((part) => part !== 'groups')!;
    const without = list.workstreams.filter((one) => one.id !== id);
    if (path.startsWith('groups/')) {
      if (isOther(list.groups.find((one) => one.id === id)?.context)) return OTHER;
      const { contextWas: _, ...change } = body as Partial<WorkGroup> & { contextWas?: string };
      return say(changed({ ...list, groups: list.groups.map((one) => (one.id === id ? { ...one, ...change } : one)) }));
    }
    if (path.endsWith('/merge')) return say(changed({ ...list, workstreams: without }));
    if (path.endsWith('/dismiss')) {
      const own = list.workstreams.find((one) => one.id === id)!;
      const how = body as unknown as WorkstreamDismiss;
      away.set(id, own);
      return say(changed({ ...list, workstreams: without, dismissed: [dismissed(id, own.groupId, own.name, { why: how.why, of: how.why === 'duplicate' ? how.of : null }), ...list.dismissed] }));
    }
    if (path.endsWith('/restore')) {
      const gone = list.dismissed.find((one) => one.id === id)!;
      return say(changed({ ...list, workstreams: [...list.workstreams, away.get(id) ?? row(id, gone.groupId, { name: gone.name })], dismissed: list.dismissed.filter((one) => one !== gone) }));
    }
    if (isOther(list.workstreams.find((one) => one.id === id)?.context)) return OTHER;
    const { newGroup, contextWas: _, name, ...rest } = body as WorkstreamChange;
    const made = newGroup ? [group('g-new', newGroup)] : [];
    const change = { ...rest, ...(name === undefined ? {} : { name: name ?? 'Found name' }), ...(newGroup ? { groupId: 'g-new' } : {}) } as Partial<FoundWorkstream>;
    return say(changed({ ...list, groups: [...list.groups, ...made], workstreams: list.workstreams.map((one) => (one.id === id ? { ...one, ...change } : one)) }));
  };
  /** Null for a call about something else. */
  const handle = (url: string, method = 'GET', body?: string | null) => {
    const [, path] = /^\/api\/workstreams(?:\/(.*))?$/.exec(url) ?? [undefined, null];
    return path === null ? null : reply(method, path ?? '', body ? JSON.parse(body) : {});
  };
  return Object.assign(server, { handle });
}
