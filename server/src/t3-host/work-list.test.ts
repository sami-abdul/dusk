import { describe, expect, it, vi } from 'vitest';
import type { PullSight } from '../pulls/types.js';
import { modelWords } from './model-words.js';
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

  it('says why a pull request is on a thread', () => {
    const read = readWorkThread(thread('t1', {
      modelSelection: { instanceId: 'claude', model: 'claude-opus-5-6', options: [] }, branchPullRequest: { ...pull({ number: 10, url: 'https://github.com/northwind/shop/pull/10' }), source: undefined },
      pullRequests: [pull({ source: 'created' }), pull({ number: 8, url: 'https://github.com/northwind/shop/pull/8', source: 'stack' }), pull({ number: 9, url: 'https://github.com/northwind/shop/pull/9', reviewTarget: true })],
    }));
    expect(read?.model).toBe('Opus 5.6');
    expect(read?.pulls.map(({ number, source, ofBranch, underReview }) => [number, source, ofBranch, underReview])).toEqual([
      [7, 'created', false, false], [8, 'stack', false, false], [9, 'agent', false, true], [10, null, true, false],
    ]);
  });

  describe('how T3 saw a pull request', () => {
    const ID = 'pull:https://github.com/northwind/shop/pull/7';
    const saw = (snapshot: object, more: object = {}) => pull({ snapshot: { state: 'open', title: 'Pay by card', headBranch: 'feat/card', updatedAt: '2026-12-24T08:00:00Z', syncedAt: '2026-12-24T08:01:00Z', ...snapshot }, ...more });
    function told(...messages: unknown[]) {
      const [list, onPulls] = [new WorkList(), vi.fn<(sights: ReadonlyMap<string, PullSight>) => void>()];
      list.onPulls = onPulls;
      for (const message of messages) list.take(message);
      return { list, sights: onPulls.mock.calls.map(([sights]) => sights) };
    }

    it('tells of its tests, reviews and conflicts in words of its own', () => {
      const { sights } = told(whole([], [thread('t1', { pullRequests: [saw({
        isDraft: true, checksState: 'pending', reviewDecision: 'changes-requested', mergeability: 'conflicting', author: { login: 'dana', name: 'Dana Reyes', avatarUrl: null },
      })] })]));
      expect(sights).toEqual([new Map([[ID, {
        url: 'https://github.com/Northwind/Shop/pull/7', repository: 'Northwind/Shop', number: 7, title: 'Pay by card', branch: 'feat/card', state: 'open', draft: true,
        author: { login: 'dana', name: 'Dana Reyes', kind: 'person' }, checks: 'running', conflict: true, decision: 'changes',
        movedAt: '2026-12-24T08:00:00.000Z', mergedAt: null, closedAt: null, seenAt: '2026-12-24T08:01:00.000Z',
      }]])]);
    });

    it('says nothing of one whose address may not open from here', () => {
      const { list, sights } = told(whole([], [thread('t1', { pullRequests: [saw({}), saw({}, { number: 9, url: 'javascript:alert(9)//github.com/northwind/shop/pull/9' })] })]));
      expect([list.all.threads[0].pulls.length, sights.map((all) => [...all.keys()])]).toEqual([2, [[ID]]]);
    });

    it('tells one without tests from one whose tests nobody knows', () => {
      const of = (snapshot: object) => told(whole([], [thread('t1', { pullRequests: [saw(snapshot)] })])).sights[0].get(ID);
      expect(of({ checksState: null, reviewDecision: null })).toMatchObject({ checks: 'none', decision: 'none', conflict: null });
      expect(of({})).toMatchObject({ checks: null, decision: null, draft: null, author: null });
      expect(of({ checksState: 'odd', reviewDecision: 3, mergeability: 'unknown', isDraft: 'yes', author: 'dana' })).toMatchObject({ checks: null, decision: null, conflict: null, draft: null, author: null });
    });

    it('goes by the thread that T3 looked at last, and says nothing of one that it never looked at', () => {
      const old = thread('t1', { settledAt: '2026-12-20T09:00:00Z', pullRequests: [saw({ syncedAt: '2026-12-20T09:00:00Z' })] });
      const now = thread('t2', { pullRequests: [saw({ state: 'merged' }), pull({ number: 8, url: 'https://github.com/northwind/shop/pull/8', snapshot: null })] });
      for (const threads of [[old, now], [now, old]]) expect([...told(whole([], threads)).sights[0]].map(([id, { state }]) => [id, state])).toEqual([[ID, 'merged']]);
    });

    it('is no news for the sorting when only its tests ended', () => {
      const { list, sights } = told(whole([], [thread('t1', { pullRequests: [saw({ checksState: 'pending' })] })]));
      const { revision } = list;
      list.take({ kind: 'thread.updated', thread: thread('t1', { pullRequests: [saw({ checksState: 'passing', syncedAt: '2026-12-24T08:09:00Z' })] }) });
      expect([list.revision, sights.length]).toEqual([revision, 1]);
    });

    it('follows those of the threads that the person is not done with', () => {
      const { list } = told(whole([], [thread('t1', { pullRequests: [saw({})] }), thread('t2', { pullRequests: [saw({})] })]));
      const follows = () => list.follows(ID);
      expect(follows()).toBe(true);
      list.take({ kind: 'thread.updated', thread: thread('t1', { pullRequests: [saw({})], settledAt: '2026-12-24T09:00:00Z' }) });
      expect(follows()).toBe(true);
      list.take({ kind: 'thread.removed', threadId: 't2' });
      expect(follows()).toBe(false);
      list.take({ kind: 'thread.updated', thread: thread('t1', { pullRequests: [saw({})] }) });
      const later = new WorkList();
      later.goOnFrom(list);
      expect(later.follows(ID)).toBe(true);
      later.take(whole([], [thread('t3')]), true);
      expect(later.follows(ID)).toBe(false);
    });
  });

  it('leaves out what a newer T3 says in another way, and keeps the rest', () => {
    const { threads } = listOf(
      whole([null, { id: 4 }], [thread('t1', { pullRequests: [{ odd: true }, pull({ url: 'no address' })], issues: 'none', group: 7, branch: ['x'] }), { title: 'No ID' }, 'odd']),
      { kind: 'something.new' }, null, 'odd', { kind: 'thread.updated' }, { kind: 'project.updated', project: 5 },
    );
    expect(threads).toMatchObject([{ id: 't1', pulls: [], issues: [], group: null, branch: null }]);
  });
});

describe('a model as a person says it', () => {
  it.each([
    ['claude-opus-5-6', 'Opus 5.6'], ['claude-opus-5-6[1m]', 'Opus 5.6'], ['claude-opus-4-20250514', 'Opus 4'], ['claude-3-5-sonnet-20241022', 'Sonnet 3.5'], ['anthropic/claude-opus-5.6', 'Opus 5.6'],
    ['gpt-6.2-sol', 'GPT-6.2 Sol'], ['gpt-5.6-mini', 'GPT-5.6 Mini'], ['gpt-6.4-astra-2026-11-01', 'GPT-6.4 Astra'], ['gpt-6-luna', 'GPT-6 Luna'], ['gemini-4-neon', 'Gemini 4 Neon'], ['o5-mini', 'o5 Mini'],
    ['composer', 'Composer'], ['default', null], ['', null],
  ])('says %s as %s', (slug, words) => {
    expect(modelWords(slug)).toBe(words);
  });
});
