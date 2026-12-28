import { afterEach, describe, expect, it } from 'vitest';
import { ask, machine, project, pull, reviews, row, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { setPersonTimeZone } from '../../person-time.js';
import { hashDecisionItem } from '../../services/decisions.js';
import type { RuntimeConfig } from '../../types.js';
import type { AskedSources, SourceSnapshot } from '../service.js';
import { workSource } from './source.js';

afterEach(() => setPersonTimeZone(null));

describe('what the server knows of the work', () => {
  const studio = machine('Studio', [project('a', 'a', 'northwind/app'), project('b', 'Notes')], [thread('a', 'App', { id: 'app' }), { ...thread('b', 'Notes', { id: 'notes' }), running: true }]);
  const list = (label: string, state: string, arrived = false) => ({ environmentId: label, label, state, arrived, threads: [] });
  interface Known { machines?: object[]; tools?: SourceSnapshot['configured']; asked?: Record<string, boolean>; rows?: SourceSnapshot['workstreams']; items?: object[]; logins?: string[]; open?: object[]; putOff?: object[]; dueCards?: object[] }
  /** `asked` says of each tool that was asked whether it has answered. */
  function from({ machines = [list('Studio', 'read', true)], tools = [], asked = {}, rows = [], items = [], logins = ['dana-at-work'], open = [{}], putOff = [], dueCards = [] }: Known = {}) {
    return workSource({
      config: { workspaces: STARTING_WORKSPACES, operatorNames: ['Dana Reyes', '@danareyes', 'me'], excludeThreadTitlePatterns: ['^private'], metaThreadTitlePatterns: ['^Morning brief$'] } as unknown as RuntimeConfig,
      store: { listTrackerItems: () => items as never, listDueCards: (status) => dueCards.filter((one) => (one as { status: string }).status === status) as never }, contexts: { placeWorkstreams: (rows) => rows.map((one) => ({ ...one, contextId: 'work', contextLabel: 'Work' })) },
      tools: {
        held: () => ({ configured: tools, unavailable: [], workstreams: rows, syncedAt: null }), logins: () => logins, whole: () => new Map(),
        asked: () => new Map(Object.entries(asked).map(([tool, hasAnswered]) => [tool, { account: `${tool}:1`, hasAnswered }])) as AskedSources,
      },
      machines: {
        threadLists: () => machines as never, workLists: () => [studio], workStamp: () => 'one',
        threadNow: (_id, one) => studio.threads.filter(({ id }) => id === one).map(({ title, projectId }) => ({ title, project: studio.projects.find(({ id }) => id === projectId) ?? null }))[0] ?? null,
        openAsks: () => open.map((card) => ({ environmentId: 'Studio', threadId: 'app', card: { id: 'card-1', title: 'App', summary: 'Which colour?', body: '', items: [], groupId: 'north', ...card } as never })),
        putOffAsks: () => putOff.map((card) => ({ environmentId: 'Studio', threadId: 'app', card: { id: 'card-2', title: 'App', summary: 'Which size?', body: '', items: [], ...card } as never })),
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
    const all = [list('Studio', 'read', true), list('Laptop', 'offline', true), list('Desk', 'offline'), list('Attic', 'off'), list('Porch', 'sending')];
    expect(from({ machines: all, tools: ['linear', 'plane'], asked: { github: true, linear: false, plane: true } }).away()).toEqual({
      machines: new Set(['Desk', 'Porch']), tools: new Set(['linear']), accounts: new Map([['github', 'github:1'], ['linear', 'linear:1'], ['plane', 'plane:1']]), isNameless: false,
    });
    // The GitHub CLI brings pull requests without an account. Nobody is missed on a computer without any tool.
    expect(from({ tools: ['plane'] }).away()).toMatchObject({ tools: new Set(['github', 'plane']), accounts: new Map() });
    expect(from().away().tools).toEqual(new Set());
    expect(from({ machines: all }).isRead()).toBe(false);
    expect(from({ machines: all.slice(0, 4) }).isRead()).toBe(true);
    expect([from({ tools: ['linear'] }).isRead(), from({ tools: ['linear'], asked: { linear: false } }).isRead()]).toEqual([false, true]);
    expect([from().isThere(), from({ machines: [list('Attic', 'off')] }).isThere(), from({ machines: [], tools: ['linear'] }).isThere()]).toEqual([true, false, true]);
  });

  it('says of no agent that it is at work on a machine that went away, and when GitHub named nobody', () => {
    const at = (state: string) => from({ machines: [list('Studio', state, true)] });
    const running = (state: string) => at(state).facts().machines[0].threads.map((one) => one.running);
    expect(['read', 'sending', 'offline', 'signed_out'].map(running)).toEqual([[false, true], [false, true], [false, false], [false, false]]);
    expect(at('offline').stamp()).not.toBe(at('read').stamp());
    // It does so only along with a pull request.
    const tools: Known['tools'] = ['github'];
    expect([from({ tools, logins: [] }), from({ tools }), from({ logins: [] })].map((one) => one.away().isNameless)).toEqual([true, false, false]);
  });

  it('changes its stamp with what the board says, not with each read of it, and names the thread of an ask', () => {
    const board = (more: Known = {}) => from({ tools: ['github'], rows: [reviews([])], ...more }).stamp();
    expect(board()).toBe(board());
    // Now it is known that a tool has nothing, and one more pull request came.
    expect(board({ rows: [], asked: { github: true } })).not.toBe(board({ rows: [], asked: { github: false } }));
    expect(board({ rows: [reviews([pull('northwind/app', 1, 'Photos')])] })).not.toBe(board());
    expect(from({ items: [{ ownerBucket: 'me', assigneeName: null, issueKey: 'NW-1' }] }).stamp()).not.toBe(from().stamp());
    expect(from().asks()).toEqual([{ ...ask('card-1', 'Studio:app', 'Which colour?', { now: true }, 'north'), more: [] }]);
    expect(['app', 'notes', 'gone'].map((id) => from().threadNow('Studio', id))).toEqual([
      { title: 'App', place: 'repository:github.com/northwind/app' }, { title: 'Notes', place: 't3_project:Studio:b' }, null,
    ]);
  });

  it('says of an ask what its card shows: the words of a plan, and the day of each part that this one found in it', () => {
    setPersonTimeZone('Asia/Tokyo');
    const filed = { ask: 'One letter through the studio by Thursday, and file the grant by Tuesday', defaultAction: '', deadlinePkt: null };
    const itemHash = hashDecisionItem(filed);
    const words = (ask: string) => ({ words: { ask, defaultAction: '' }, reading: { kind: 'do', quote: ask, about: '', answers: [] } });
    const by = (day: string, itemHash: string) => ({ day, at: null, is: 'by', quote: '', messageId: null, saidBy: 'agent', itemHash, deadlinePkt: null, deadlineAt: null });
    const grant = words('File the grant.');
    const read = { askMessageId: 'message-1', at: '2026-12-25T06:00:00.000Z', by: 'Plan' };
    const card = { kind: 'decision', priority: 'normal', status: 'open', askMessageId: 'message-1', body: filed.ask, items: [filed], metadata: {
      askRead: { ...read, needsYou: true, needed: { 0: by('2026-12-31', itemHash), 1: by('2026-12-29', 'grant') } },
      askReading: { ...read, id: 'one', title: '', items: { 0: { itemHash, ...words('Take one letter through the studio.') } }, more: [{ words: grant.words, item: { ...filed, ask: 'file the grant', mark: 'grant', after: 0, reading: grant.reading } }] },
    } };
    const { card: _card, groupId: _group, ref: _ref, need: letter } = ask('card-1', 'Studio:app', 'Take one letter through the studio.', { day: '2026-12-31' });
    expect(from({ open: [card] }).asks()).toEqual([{ ...ask('card-1', 'Studio:app', 'File the grant.', { day: '2026-12-29' }, 'north'), more: [letter] }]);
  });

  it('has what the person put off at the time that they gave, by the IDs that the work has', () => {
    setPersonTimeZone('Asia/Tokyo');
    const [until, soon] = ['2026-12-27T20:00:00.000Z', '2026-12-25T06:00:00.000Z'];
    const { card: _card, ...putOff } = ask('card-2', 'Studio:app', 'Which size?', { day: '2026-12-28', at: until, is: 'from' });
    // One that has no time waits until its agent asks anew.
    expect(from({ putOff: [{ snoozedUntil: until }, { snoozedUntil: null }] }).asksPutOff()).toEqual([putOff]);
    const dueCards = [
      { status: 'snoozed', snoozedUntil: until, taskIds: ['linear:a1', 'plane:shop:b2'] }, { status: 'snoozed', snoozedUntil: soon, taskIds: ['linear:c3'] },
      { status: 'open', snoozedUntil: null, taskIds: ['linear:d4'] }, { status: 'snoozed', snoozedUntil: soon, taskIds: [] },
    ];
    expect([...from({ dueCards }).tasksPutOff()]).toEqual([['linear:a1', Date.parse(until)], ['plane:b2', Date.parse(until)], ['linear:c3', Date.parse(soon)]]);
  });
});
