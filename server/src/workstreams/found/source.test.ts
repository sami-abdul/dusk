import { describe, expect, it } from 'vitest';
import { machine, project, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import type { RuntimeConfig, TrackerPullRequest } from '../../types.js';
import type { SourceSnapshot } from '../service.js';
import { workSource } from './source.js';

describe('what the server knows of the work', () => {
  const studio = machine('Studio', [project('a', 'a', 'northwind/app'), project('b', 'Notes')], [thread('a', 'App', { id: 'app' }), thread('b', 'Notes', { id: 'notes' })]);
  const list = (label: string, state: string, arrived = false) => ({ environmentId: label, label, state, arrived, threads: [] });
  function from({ machines = [list('Studio', 'read', true)], held = {}, items = [], names = ['Dana Reyes', '@danareyes', 'me'] }: { machines?: object[]; held?: Partial<SourceSnapshot>; items?: object[]; names?: string[] } = {}) {
    const said: SourceSnapshot = { configured: [], unavailable: [], workstreams: [], syncedAt: null, ...held };
    return workSource({
      config: { workspaces: STARTING_WORKSPACES, operatorNames: names, excludeThreadTitlePatterns: ['^private'], metaThreadTitlePatterns: ['^Morning brief$'] } as unknown as RuntimeConfig,
      store: { listTrackerItems: () => items as never }, contexts: { placeWorkstreams: (rows) => rows.map((one) => ({ ...one, contextId: 'work', contextLabel: 'Work' })) },
      tools: { held: () => said, logins: () => ['dana-at-work'] },
      machines: {
        threadLists: () => machines as never, workLists: () => [studio], workStamp: () => 'one', projectOf: (_id, one) => studio.projects.find(({ id }) => id === studio.threads.find((it) => it.id === one)?.projectId) ?? null,
        openAsks: () => [{ environmentId: 'Studio', threadId: 'app', card: { id: 'card-1', title: 'App', summary: 'Which colour?' } as never }],
      },
    });
  }

  it('knows the person by the names in the settings file and in the tools', () => {
    const items = [{ ownerBucket: 'me', assigneeName: 'Dana R.', issueKey: 'NW-1' }, { ownerBucket: 'me', assigneeName: 'Dana R., Theo Lindqvist', issueKey: 'NW-2' }, { ownerBucket: 'other', assigneeName: 'Theo Lindqvist', issueKey: 'NW-3' }];
    const { me, mine, ownWorkspaces, leftOut, started } = from({ items }).facts();
    expect(me).toEqual({ names: ['Dana Reyes', 'Dana R.'], logins: ['danareyes', 'dana-at-work'] });
    expect([[...mine], ownWorkspaces]).toEqual([['NW-1', 'NW-2'], false]);
    expect(['private diary', 'Morning brief', 'App'].map(leftOut)).toEqual([true, true, false]);
    expect([started(studio.threads[0]), started(thread('a', 'Agent', { by: 'agent' }))]).toEqual([true, false]);
  });

  it('says what is away, and when everything that can answer did', () => {
    const tools = (configured: string[], held: Partial<SourceSnapshot> = {}) => ({ configured, ...held }) as Partial<SourceSnapshot>;
    const all = [list('Studio', 'read', true), list('Laptop', 'offline', true), list('Desk', 'offline'), list('Attic', 'off'), list('Porch', 'sending')];
    const at = { syncedAt: '2026-12-24T09:00:00.000Z' };
    const shop = (pulls: TrackerPullRequest[] = []) => [row('plane:planeProjects', 'Shop', null, [['SHOP-1', 'Photos', { pulls }]])];
    expect(from({ machines: all, held: tools(['github', 'linear', 'plane'], { unavailable: ['linear', 'plane'], ...at, workstreams: shop() }) }).away())
      .toEqual({ machines: new Set(['Desk', 'Porch']), tools: new Set(['linear']) });
    // The GitHub CLI brings pull requests without an account, and they stand at the tasks.
    expect(from({ held: tools(['plane']) }).away().tools).toEqual(new Set(['github', 'plane']));
    expect(from({ held: tools(['plane'], { ...at, unavailable: ['github'], workstreams: shop() }) }).away().tools).toEqual(new Set(['github']));
    expect(from({ held: tools(['plane'], { ...at, unavailable: ['github'], workstreams: shop([pull('northwind/app', 1, 'Photos')]) }) }).away().tools).toEqual(new Set());
    expect(from().away().tools).toEqual(new Set());
    // GitHub says nothing of a day without pull requests. Before its first read that means nothing.
    expect(from({ held: tools(['github'], { syncedAt: '2026-12-24T09:00:00.000Z' }) }).away().tools).toEqual(new Set());
    expect(from({ held: tools(['github']) }).away().tools).toEqual(new Set(['github']));
    expect(from({ machines: all }).isRead()).toBe(false);
    expect(from({ machines: all.slice(0, 4) }).isRead()).toBe(true);
    expect([from({ held: tools(['linear']) }).isRead(), from({ held: tools(['linear'], { unavailable: ['linear'] }) }).isRead()]).toEqual([false, true]);
    expect([from().isThere(), from({ machines: [list('Attic', 'off')] }).isThere(), from({ machines: [], held: tools(['linear']) }).isThere()]).toEqual([true, false, true]);
  });

  it('changes its stamp with what the board says, not with each read of it, and names the thread of an ask', () => {
    const board = (more: Partial<SourceSnapshot> = {}) => from({ held: { workstreams: [reviews([])], configured: ['github'], ...more } }).stamp();
    const at = (time: string) => ({ syncedAt: `2026-12-24T${time}:00.000Z` });
    expect(board()).toBe(board());
    expect(board(at('09:00'))).toBe(board(at('09:02')));
    // Now it is known that a tool has nothing, and one more pull request came.
    expect(board({ ...at('09:00'), workstreams: [] })).not.toBe(board({ workstreams: [] }));
    expect(board({ workstreams: [reviews([pull('northwind/app', 1, 'Photos')])] })).not.toBe(board());
    expect(from({ items: [{ ownerBucket: 'me', assigneeName: null, issueKey: 'NW-1' }] }).stamp()).not.toBe(from().stamp());
    expect(from().asks()).toEqual([{ card: 'card-1', ref: 'Studio:app', text: 'Which colour?' }]);
    expect(['app', 'notes', 'gone'].map((id) => from().placeOf('Studio', id))).toEqual(['repository:github.com/northwind/app', 't3_project:Studio:b', null]);
  });
});
