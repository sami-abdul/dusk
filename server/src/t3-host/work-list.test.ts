import { describe, expect, it } from 'vitest';
import { readWorkThread, WorkList } from './work-list.js';

const project = (id: string, more: object = {}) => ({ id, title: 'shop', workspaceRoot: '/home/dana/shop', archivedAt: null, ...more });
const thread = (id: string, more: object = {}) => ({
  id, title: 'Checkout', projectId: 'p1', createdBy: 'user', creationSource: 'web', status: 'idle', activeRunId: null, updatedAt: '2026-12-24T09:00:00Z', ...more,
});
const pull = (more: object = {}) => ({
  host: 'github.com', repository: 'Northwind/Shop', number: 7, url: 'https://github.com/Northwind/Shop/pull/7', source: 'agent',
  snapshot: { state: 'open', title: 'NW-7 Pay by card', headBranch: 'feat/nw-7-card' }, ...more,
});
function listOf(...messages: unknown[]) {
  const list = new WorkList();
  for (const message of messages) list.take(message);
  return list.all;
}
const whole = (projects: unknown[], threads: unknown[]) => ({ kind: 'snapshot', snapshot: { projects, threads } });

describe('what a machine says of the work on it', () => {
  it('knows the repository of a project, and never its folder', () => {
    const { projects } = listOf(whole([project('p1', { hasCustomTitle: true, repositoryIdentity: { canonicalKey: 'github.com/Northwind/Shop', webUrl: 'https://github.com/Northwind/Shop' } })], []));
    expect(projects).toEqual([{
      id: 'p1', title: 'shop', named: true, repository: { key: 'github.com/northwind/shop', name: 'Northwind/Shop', url: 'https://github.com/Northwind/Shop' },
    }]);
    expect(JSON.stringify(projects)).not.toContain('/home/dana');
  });

  it('learns of repositories later without losing the threads', () => {
    const { projects, threads } = listOf(
      whole([project('p1')], [thread('t1')]),
      { ...whole([project('p1', { repositoryIdentity: { canonicalKey: 'github.com/northwind/shop' } })], []), resolvedRepositoryIdentityRoots: ['/home/dana/shop'] },
    );
    expect(projects[0].repository?.name).toBe('northwind/shop');
    expect(threads).toHaveLength(1);
  });

  it('starts over with the list of a new connection', () => {
    expect(listOf(whole([project('p1')], [thread('t1')]), whole([project('p2')], [thread('t2')]))).toMatchObject({ projects: [{ id: 'p2' }], threads: [{ id: 't2' }] });
  });

  it('starts over too when a new connection sends its list together with the repositories', () => {
    const list = new WorkList();
    list.take(whole([project('p1')], [thread('t1'), thread('t2')]), true);
    list.take({ ...whole([project('p1')], [thread('t2')]), resolvedRepositoryIdentityRoots: ['/home/dana/shop'] }, true);
    expect(list.all.threads.map(({ id }) => id)).toEqual(['t2']);
  });

  it('follows changes, and drops what is put away, removed or moved to another machine', () => {
    const { projects, threads } = listOf(
      whole([project('p1'), project('p2'), project('p3')], ['t1', 't2', 't3', 't4', 't5'].map((id) => thread(id))),
      { kind: 'thread.updated', thread: thread('t1', { title: 'Returns' }), location: 'active' },
      { kind: 'thread.updated', thread: thread('t2'), location: 'archive' },
      { kind: 'thread.updated', thread: thread('t3', { deletedAt: '2026-12-24T09:00:00Z' }) },
      { kind: 'thread.removed', threadId: 't4' },
      { kind: 'thread.updated', thread: thread('t5', { handoff: { state: 'departed', environmentId: 'studio', label: 'Studio' } }), location: 'active' },
      { kind: 'project.updated', project: project('p1', { title: 'Shop' }) },
      { kind: 'project.updated', project: project('p2', { archivedAt: '2026-12-24T09:00:00Z' }) },
      { kind: 'project.removed', projectId: 'p3' },
    );
    expect(projects.map(({ title }) => title)).toEqual(['Shop']);
    expect(threads.map(({ title }) => title)).toEqual(['Returns']);
  });

  it('keeps what an earlier connection heard until the machine sends its list again', () => {
    const [earlier, list] = [new WorkList(), new WorkList()];
    earlier.take(whole([project('p1')], [thread('t1')]));
    list.goOnFrom(earlier);
    expect([list.all, list.revision, list.threadNow('t1')?.project?.id]).toEqual([earlier.all, earlier.revision, 'p1']);
    list.take(whole([project('p1')], [thread('t2')]), true);
    expect(list.all.threads.map(({ id }) => id)).toEqual(['t2']);
    expect(list.revision).toBeGreaterThan(earlier.revision);
    expect(earlier.all.threads.map(({ id }) => id)).toEqual(['t1']);
  });

  it('counts only what says something new, and knows what a thread is called and the project that it is in now', () => {
    const list = new WorkList();
    list.take(whole([project('p1'), project('p2')], [thread('t1')]));
    const { revision } = list;
    // T3 sends a thread again for each message in it.
    list.take({ kind: 'thread.updated', thread: thread('t1', { updatedAt: '2026-12-24T10:00:00Z' }), location: 'active' });
    list.take({ kind: 'thread.removed', threadId: 'gone' });
    expect([list.revision, list.threadNow('t1')?.project?.id, list.threadNow('gone')]).toEqual([revision, 'p1', null]);
    list.take({ kind: 'thread.updated', thread: thread('t1', { projectId: 'p2', title: 'Returns' }), location: 'active' });
    expect([list.revision, list.threadNow('t1')]).toEqual([revision + 1, { title: 'Returns', project: expect.objectContaining({ id: 'p2' }) }]);
    list.take({ kind: 'thread.removed', threadId: 't1' });
    expect([list.revision, list.threadNow('t1')]).toEqual([revision + 2, null]);
  });

  it('says who started a thread, for whom it works, and what it works on', () => {
    expect(readWorkThread(thread('t1', {
      createdBy: 'agent', creationSource: 'mcp', branch: 'feat/nw-7-card', group: { id: 'g', name: 'Northwind ' }, pinnedAt: '2026-12-20T09:00:00Z', status: 'queued',
      delegatedFrom: { environmentId: 'laptop', threadId: 'lead', title: 'Shop' }, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: 't1' },
      latestUserAuthoredMessageAt: '2026-12-23T09:00:00Z', issues: [{ key: 'uuid', displayKey: 'NW-7', title: 'Pay by card' }], pullRequests: [pull()],
    }))).toMatchObject({
      createdBy: 'agent', source: 'mcp', from: { environmentId: 'laptop', threadId: 'lead' }, branch: 'feat/nw-7-card', group: 'Northwind', pinned: true,
      running: true, settled: false, saidAt: '2026-12-23T09:00:00Z', issues: [{ key: 'NW-7', title: 'Pay by card' }],
      pulls: [{ number: 7, title: 'NW-7 Pay by card', branch: 'feat/nw-7-card', open: true, repository: { key: 'github.com/northwind/shop' } }],
    });
  });

  it('says when the person wrote, and never counts what an agent wrote', () => {
    const [own, other] = ['2026-12-23T09:00:00Z', '2026-12-24T08:00:00Z'];
    expect(readWorkThread(thread('t1', { latestUserAuthoredMessageAt: own, latestUserMessageAt: other }))).toMatchObject({ saidAt: own, wrote: true });
    // An older T3 names only the last message, whoever wrote it.
    expect(readWorkThread(thread('t1', { latestUserMessageAt: other }))).toMatchObject({ saidAt: other, wrote: false });
    expect(readWorkThread(thread('t1', { createdBy: 'agent', latestUserMessageAt: other }))?.saidAt).toBeNull();
  });

  it('takes a pull request once, and none that the person took off the thread', () => {
    const merged = pull({ number: 8, url: 'https://github.com/northwind/shop/pull/8', snapshot: { state: 'merged' } });
    const dismissed = pull({ number: 9, url: 'https://github.com/northwind/shop/pull/9', source: 'stack-dismissed' });
    const read = readWorkThread(thread('t1', {
      pullRequests: [pull(), merged, dismissed], linkedPullRequest: pull(), branchPullRequest: { ...dismissed, host: undefined, source: undefined },
    }));
    expect(read?.pulls.map(({ number, open }) => [number, open])).toEqual([[7, true], [8, false]]);
  });

  it('leaves out what a newer T3 says in another way, and keeps the rest', () => {
    const { threads } = listOf(
      whole([null, { id: 4 }], [thread('t1', { pullRequests: [{ odd: true }, pull({ url: 'no address' })], issues: 'none', group: 7, branch: ['x'] }), { title: 'No ID' }, 'odd']),
      { kind: 'something.new' }, null, 'odd', { kind: 'thread.updated' }, { kind: 'project.updated', project: 5 },
    );
    expect(threads).toMatchObject([{ id: 't1', pulls: [], issues: [], group: null, branch: null }]);
  });
});
