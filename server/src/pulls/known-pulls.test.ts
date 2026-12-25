import { pullBuild } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askedAt, person, pullAtGitHub, review, StandInGitHub } from '../__tests__/fixtures/github-pulls.js';
import { Store } from '../db.js';
import type { LinkedGitHub, LinkedHttpResponse } from '../linked-accounts/types.js';
import type { GitHubPr, OpenPulls } from '../workstreams/github.js';
import { KnownPulls, type KnownPullsDependencies } from './known-pulls.js';
import { PullStore } from './store.js';
import type { PullSight } from './types.js';

const MINUTE_MS = 60_000;
const at = (time: string) => `2026-12-24T${time}:00.000Z`;
const urlOf = (number: number, repository = 'northwind/shop') => `https://github.com/${repository}/pull/${number}`;
const idOf = (number: number, repository?: string) => pullBuild(urlOf(number, repository));
const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
/** How T3 saw one: open, moved at 09:00 and looked at a minute later. */
const sight = (number: number, more: Partial<PullSight> = {}): PullSight => ({
  url: urlOf(number), repository: 'northwind/shop', number, title: `Change ${number}`, branch: `feat/change-${number}`, state: 'open', draft: false, author: { login: 'dana-reyes', name: 'Dana Reyes', kind: 'person' },
  checks: 'passing', conflict: false, decision: 'none', movedAt: at('09:00'), mergedAt: null, closedAt: null, seenAt: at('09:01'), ...more,
});
const sights = (...all: PullSight[]) => new Map(all.map((one) => [pullBuild(one.url), one]));
const MERGED = { state: 'merged', movedAt: at('09:20'), mergedAt: at('09:20'), closedAt: at('09:20'), seenAt: at('09:21') } as const;
const mergedAtGitHub = (number: number) => pullAtGitHub(number, { state: 'MERGED', updatedAt: MERGED.movedAt, mergedAt: MERGED.mergedAt, closedAt: MERGED.closedAt });
/** The board's list of a repository that was read whole. */
const board = (...prs: Partial<GitHubPr>[]): OpenPulls => ({
  by: 'cli', prs: prs.map((pr) => ({ repository: 'northwind/shop', number: 7, title: 'Change 7', url: urlOf(7), updatedAt: at('09:00'), isDraft: false, mergeStateStatus: 'CLEAN', statusCheckRollup: [{ state: 'SUCCESS' }], ...pr })),
  wouldHave: ({ repository }) => repository === 'northwind/shop',
});

const stores: Store[] = [];
const services: KnownPulls[] = [];
beforeEach(() => void vi.useFakeTimers({ now: new Date(at('09:30')) }));
afterEach(() => {
  for (const one of services.splice(0)) one.close();
  for (const one of stores.splice(0)) one.close();
  vi.useRealTimers();
});

/** The one module with a GitHub account that is connected, and with a page open. */
function bench(github: StandInGitHub, more: Partial<KnownPullsDependencies> & { db?: Store } = {}) {
  const db = more.db ?? new Store(':memory:');
  if (!more.db) stores.push(db);
  let account: LinkedGitHub | null = { generation: 1, route: { mode: 'ask' } as unknown as LinkedGitHub['route'], ask: github.ask };
  const isOpen = { page: true };
  const warn = vi.fn();
  const pulls = new KnownPulls({
    config: { workspaces: [], operatorNames: [], prReviewerRules: [] }, store: new PullStore(db), follows: () => true, account: () => account, logins: () => ['dana-reyes'], listening: () => isOpen.page,
    ghApi: async () => null, warn, ...more,
  });
  services.push(pulls);
  const news = vi.fn<(ids: ReadonlySet<string>) => void>();
  pulls.onNews = news;
  return {
    pulls, news, warn, db, isOpen,
    /** What is known of one, as somebody who looks for it at a list. */
    of: (number: number, repository?: string) => pulls.known([idOf(number, repository)]).get(idOf(number, repository)),
    connect(next: LinkedGitHub | null) {
      account = next;
      pulls.accountChanged();
    },
    /** Lets GitHub answer, and the time pass that this takes. */
    settle: (ms = 1_000) => vi.advanceTimersByTimeAsync(ms),
  };
}

describe('what is known of a pull request', () => {
  it('answers at once with what T3 said, and tells when GitHub has said the rest', async () => {
    const lee = person('lee-park', 'Lee Park');
    const { pulls, news, of, settle } = bench(new StandInGitHub(pullAtGitHub(7, { asked: [lee], events: [askedAt(lee, '08:30')] })));
    pulls.hear('studio', sights(sight(7)));
    const first = of(7);
    expect(first).toMatchObject({ id: idOf(7), state: 'open', checks: 'passing', author: { name: 'Dana Reyes' }, asked: null, reviews: null, openedAt: null });
    await settle();
    expect(news.mock.calls).toEqual([[new Set([idOf(7)])]]);
    const then = of(7);
    expect(then).toMatchObject({ state: 'open', asked: [{ name: 'Lee Park', since: at('08:30') }], reviews: [], openedAt: at('08:00'), readyAt: at('08:00') });
    // The same object as long as nothing changed.
    await settle(MINUTE_MS);
    expect([of(7) === then, news.mock.calls.length]).toEqual([true, 1]);
  });

  it('says nothing of one that nobody spoke of, and asks GitHub about it', async () => {
    const { of, settle } = bench(new StandInGitHub(pullAtGitHub(7)));
    expect(of(7)).toBeUndefined();
    await settle();
    expect([of(7)?.title, of(8)]).toEqual(['Change 7', undefined]);
  });

  it('goes by who saw the later change, and then by who looked later', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { updatedAt: at('09:10'), tests: 'PENDING' }));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7, { checks: 'failing' })));
    expect(of(7)?.checks).toBe('failing');
    await settle();
    expect(of(7)).toMatchObject({ checks: 'running', movedAt: at('09:10') });
    // The end of a test moves nothing, and T3 sees it.
    pulls.hear('studio', sights(sight(7, { movedAt: at('09:10'), seenAt: at('09:31') })));
    expect(of(7)?.checks).toBe('passing');
    pulls.takeBoard([board({ updatedAt: at('09:40'), statusCheckRollup: [{ state: 'FAILURE' }], mergeStateStatus: 'DIRTY' })]);
    expect(of(7)).toMatchObject({ checks: 'failing', conflict: true });
  });

  it('goes by when the board asked GitHub, and not by when it had read everything', () => {
    const { pulls, of } = bench(new StandInGitHub());
    const running = { statusCheckRollup: [{ state: 'PENDING' }] };
    pulls.hear('studio', sights(sight(7, { seenAt: at('09:29') })));
    of(7);
    pulls.takeBoard([board({ ...running, readAt: at('09:28') })]);
    expect(of(7)?.checks).toBe('passing');
    pulls.takeBoard([board({ ...running, readAt: at('09:30') })]);
    expect(of(7)?.checks).toBe('running');
  });

  it('knows that it landed as soon as anybody says so, and for good', async () => {
    const { pulls, news, of, settle } = bench(new StandInGitHub(pullAtGitHub(7)));
    pulls.hear('studio', sights(sight(7, { conflict: true })));
    of(7);
    await settle();
    news.mockClear();
    pulls.hear('studio', sights(sight(7, MERGED)));
    await settle(150);
    expect(news.mock.calls).toEqual([[new Set([idOf(7)])]]);
    expect(of(7)).toMatchObject({ state: 'merged', mergedAt: at('09:20'), conflict: null, asked: [] });
    // A machine that was away for a while still thinks that it is open.
    pulls.hear('laptop', sights(sight(7, { seenAt: at('09:35') })));
    expect(of(7)?.state).toBe('merged');
    // And GitHub's own list of open ones is a little behind.
    pulls.takeBoard([board({ updatedAt: at('09:21') })]);
    expect(of(7)).toMatchObject({ state: 'merged', movedAt: at('09:21') });
  });

  it('believes that a commit has no tests only when somebody looked five minutes after it', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { updatedAt: at('09:28'), tests: null }));
    const { pulls, of, settle } = bench(github);
    const t3Saw = (time: string) => pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at(time), seenAt: at(time) })));
    t3Saw('09:28');
    of(7);
    await settle(2 * MINUTE_MS);
    expect(of(7)?.checks).toBeNull();
    await settle(MINUTE_MS + 1_000);
    expect([of(7)?.checks, github.questions.length]).toEqual(['none', 2]);
    // A comment starts none, though Dusk says "not known" for the seconds until GitHub has answered.
    github.put(pullAtGitHub(7, { updatedAt: at('09:40'), tests: null }));
    await settle(8 * MINUTE_MS);
    t3Saw('09:40');
    expect(of(7)?.checks).toBeNull();
    await settle(MINUTE_MS);
    expect([of(7)?.checks, github.questions.length]).toEqual(['none', 3]);
    // The next commit can, and is not counted as free of tests even before GitHub answers.
    github.put(pullAtGitHub(7, { updatedAt: at('09:43'), tests: null, headRefOid: 'second' }));
    await settle(MINUTE_MS);
    t3Saw('09:43');
    expect(of(7)?.checks).toBeNull();
    await settle(MINUTE_MS);
    expect(of(7)?.checks).toBeNull();
    github.put(pullAtGitHub(7, { updatedAt: at('09:43'), tests: 'FAILURE', headRefOid: 'second' }));
    await settle(5 * MINUTE_MS);
    expect(of(7)?.checks).toBe('failing');
  });

  it('does not let a look that sees no tests hide tests that another look saw on the same commit', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { updatedAt: at('09:00'), tests: 'FAILURE' }));
    const { pulls, of, settle } = bench(github);
    of(7);
    await settle();
    expect(of(7)?.checks).toBe('failing');
    // A T3 whose login may not see tests looks later at the same commit and says "none".
    pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at('09:00'), seenAt: at('09:35') })));
    expect(of(7)?.checks).toBe('failing');
    // The next commit can genuinely have none, once looked at five minutes after it.
    github.put(pullAtGitHub(7, { updatedAt: at('09:40'), tests: null, headRefOid: 'second' }));
    pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at('09:40'), seenAt: at('09:40') })));
    await settle(16 * MINUTE_MS);
    expect(of(7)?.checks).toBe('none');
  });

  it('does not take time that passed for a look at the tests', async () => {
    const { pulls, isOpen, of, settle } = bench(new StandInGitHub(pullAtGitHub(7, { updatedAt: at('09:28'), tests: null })));
    of(7);
    await settle();
    isOpen.page = false;
    await settle(10 * MINUTE_MS);
    // T3 sees a conflict, and cannot say how the tests stand.
    pulls.hear('studio', sights(sight(7, { checks: null, conflict: true, movedAt: at('09:28'), seenAt: at('09:40') })));
    expect(of(7)).toMatchObject({ checks: null, conflict: true });
  });

  it('takes the word of T3 for it when nobody can ask GitHub', async () => {
    const { pulls, connect, of, settle } = bench(new StandInGitHub());
    connect(null);
    pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at('09:28'), seenAt: at('09:29') })));
    expect(of(7)?.checks).toBeNull();
    await settle(3 * MINUTE_MS);
    expect(of(7)?.checks).toBe('none');
  });

  it('does not take waiting alone for a look when the machine went away', async () => {
    let online = true;
    const { pulls, connect, of, settle } = bench(new StandInGitHub(), { follows: () => online });
    connect(null);
    pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at('09:28'), seenAt: at('09:29') })));
    expect(of(7)?.checks).toBeNull();
    online = false;
    await settle(10 * MINUTE_MS);
    expect(of(7)?.checks).toBeNull();
    // Once the machine is back and sends its list again, its word holds as of now.
    online = true;
    pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at('09:28'), seenAt: at('09:29') })));
    expect(of(7)?.checks).toBe('none');
  });

  it('does not take the conflict of an old commit for one of the new', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { updatedAt: at('09:10'), mergeable: 'UNKNOWN', headRefOid: 'second' }));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7, { conflict: true })));
    expect(of(7)?.conflict).toBe(true);
    await settle();
    expect(of(7)?.conflict).toBeNull();
    // GitHub works it out once it was asked.
    github.put(pullAtGitHub(7, { updatedAt: at('09:10'), mergeable: 'CONFLICTING', headRefOid: 'second' }));
    await settle(MINUTE_MS);
    expect([of(7)?.conflict, github.questions.length]).toEqual([true, 2]);
    // A comment repairs none, also when GitHub has to work it out again.
    github.put(pullAtGitHub(7, { updatedAt: at('09:32'), mergeable: 'UNKNOWN', headRefOid: 'second' }));
    pulls.hear('laptop', sights(sight(7, { conflict: true, movedAt: at('09:10'), seenAt: at('09:31') })));
    pulls.hear('studio', sights(sight(7, { conflict: null, movedAt: at('09:32'), seenAt: at('09:32') })));
    await settle(10 * MINUTE_MS);
    expect(of(7)?.conflict).toBe(true);
    expect(github.questions.length).toBeLessThanOrEqual(6);
  });

  it('lets go of the tests and the conflict before as soon as T3 sees a move and does not know them', async () => {
    const { pulls, of, settle } = bench(new StandInGitHub(pullAtGitHub(7, { mergeable: 'CONFLICTING', tests: 'FAILURE' })));
    of(7);
    await settle();
    expect(of(7)).toMatchObject({ checks: 'failing', conflict: true });
    pulls.hear('studio', sights(sight(7, { checks: null, conflict: null, movedAt: at('09:31'), seenAt: at('09:31') })));
    expect(of(7)).toMatchObject({ checks: null, conflict: null });
  });

  it('keeps what somebody said where the repository wants no review', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { opinions: [review('CHANGES_REQUESTED', person('lee-park'), '08:40')] }), pullAtGitHub(8, { opinions: [review('APPROVED', person('lee-park'), '08:40')] }), pullAtGitHub(9));
    const { pulls, settle } = bench(github);
    const ids = [7, 8, 9].map((number) => idOf(number));
    pulls.hear('studio', sights(...[7, 8, 9].map((number) => sight(number))));
    pulls.known(ids);
    await settle();
    // T3 looks again, and their comments hide their opinions from it.
    pulls.hear('studio', sights(...[7, 8, 9].map((number) => sight(number, { checks: 'failing', seenAt: at('09:32') }))));
    expect([...pulls.known(ids).values()].map(({ checks, decision }) => [checks, decision])).toEqual([['failing', 'changes'], ['failing', 'approved'], ['failing', 'none']]);
  });

  it('waits for a review again once those who wanted changes were asked again', async () => {
    const lee = person('lee-park', 'Lee Park');
    const wanted = { reviewDecision: 'CHANGES_REQUESTED', opinions: [review('CHANGES_REQUESTED', lee, '08:40')] };
    const github = new StandInGitHub(pullAtGitHub(7, wanted));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7, { decision: 'changes' })));
    of(7);
    await settle();
    expect(of(7)?.decision).toBe('changes');
    github.put(pullAtGitHub(7, { ...wanted, updatedAt: at('09:31'), asked: [lee], events: [askedAt(lee, '09:31')] }));
    pulls.hear('studio', sights(sight(7, { decision: 'changes', movedAt: at('09:31'), seenAt: at('09:32') })));
    await settle(MINUTE_MS);
    expect(of(7)).toMatchObject({ decision: 'required', asked: [{ name: 'Lee Park', since: at('09:31') }] });
    // A comment changes nothing of that, though T3 sees it before GitHub is asked again.
    pulls.hear('studio', sights(sight(7, { decision: 'changes', movedAt: at('09:33'), seenAt: at('09:33') })));
    expect(of(7)).toMatchObject({ decision: 'required', movedAt: at('09:33') });
    // It can be another review of theirs too, and that counts when GitHub does not say what it was.
    await settle(5 * MINUTE_MS);
    expect(of(7)?.decision).toBe('changes');
  });

  it('goes by the address that it was asked for when the repository has another name now', async () => {
    const github = new StandInGitHub();
    github.putUnderOldName('northwind/shop', pullAtGitHub(7, { repository: 'northwind/store' }));
    github.putUnderOldName('northwind/shop', pullAtGitHub(8, { repository: 'northwind/store' }));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7, { url: 'https://github.com/Northwind/Shop/pull/7', repository: 'Northwind/Shop' })));
    expect(of(7)?.movedTo).toBeNull();
    of(8);
    await settle();
    expect(of(7)).toMatchObject({ id: idOf(7), url: 'https://github.com/Northwind/Shop/pull/7', repository: 'Northwind/Shop', movedTo: idOf(7, 'northwind/store'), openedAt: at('08:00') });
    // T3 never spoke of the other one.
    expect(of(8)).toMatchObject({ id: idOf(8), url: urlOf(8), repository: 'northwind/shop', number: 8, movedTo: idOf(8, 'northwind/store') });
  });

  it('counts the reviewer of the settings file as asked when nobody else is', async () => {
    const config = { workspaces: [], operatorNames: ['Sam Ortiz'], prReviewerRules: [{ repoPattern: 'northwind/', label: 'Sam Ortiz reviewer' }] };
    const github = new StandInGitHub(
      pullAtGitHub(1), pullAtGitHub(2, { asked: [person('lee-park')] }), pullAtGitHub(3, { isDraft: true }), pullAtGitHub(4, { author: person('sam', 'Sam Ortiz') }), pullAtGitHub(5, { opinions: [review('APPROVED', person('sam', 'Sam Ortiz'), '08:40')] }),
    );
    const { pulls, settle } = bench(github, { config, logins: () => ['sam'], ghApi: (_path, _signal, query) => github.ask(query!) });
    pulls.takeBoard([]);
    const ids = upTo(5).map((number) => idOf(number));
    pulls.known(ids);
    await settle();
    expect([...pulls.known(ids).values()].map(({ asked }) => asked?.map(({ login, since }) => [login, since?.slice(11, 16)]))).toEqual([[['sam', '08:00']], [['lee-park', undefined]], [], [], []]);
  });
});

describe('the reviewer of the settings file', () => {
  const askedOf = (pulls: KnownPulls) => [...pulls.known([7, 8].map((number) => idOf(number))).values()].map(({ asked }) => asked?.map(({ login, name }) => [login, name]));
  const rule = (label: string) => ({ workspaces: [], operatorNames: ['Sam Ortiz'], prReviewerRules: [{ repoPattern: 'northwind/', label }] });
  const pullsOfSam = () => new StandInGitHub(pullAtGitHub(7, { author: person('sam-o', 'Sam Ortiz') }), pullAtGitHub(8));

  it.each(['me', 'Sam Ortiz reviewer'])('never reviews their own, also as long as nobody knows their login: %s', async (label) => {
    const github = pullsOfSam();
    const { pulls, settle } = bench(github, { config: rule(label), logins: () => [], ghApi: (_path, _signal, query) => github.ask(query!) });
    askedOf(pulls);
    await settle();
    expect(askedOf(pulls)).toEqual([[], [[null, label.replace(' reviewer', '')]]]);
  });

  it('has the login that GitHub gives for whoever asks, also after a restart', async () => {
    const github = pullsOfSam();
    github.viewer = 'sam-o';
    // Somebody else has the name of the person.
    github.put(pullAtGitHub(8, { author: person('sam-ortiz-2', 'Sam Ortiz') }));
    const more = { config: rule('me'), logins: () => [], ghApi: (_path: string, _signal?: AbortSignal, query?: string) => github.ask(query!) };
    const { pulls, db, settle } = bench(github, more);
    askedOf(pulls);
    await settle();
    expect(askedOf(pulls)).toEqual([[], [['sam-o', 'me']]]);
    pulls.close();
    expect(askedOf(bench(new StandInGitHub(), { ...more, db }).pulls)).toEqual([[], [['sam-o', 'me']]]);
  });

  it('compares logins only once the person has one, also when the rule names them by display name', async () => {
    const github = new StandInGitHub(
      pullAtGitHub(7, { author: person('sam-o', 'Sam Ortiz') }),
      pullAtGitHub(8, { author: person('sam-ortiz-2', 'Sam Ortiz') }),
      pullAtGitHub(9, { author: person('other', 'sam-o') }),
    );
    github.viewer = 'sam-o';
    const { pulls, settle } = bench(github, { config: rule('Sam Ortiz reviewer'), logins: () => ['sam-o'], ghApi: (_path, _signal, query) => github.ask(query!) });
    const ids = [7, 8, 9].map((number) => idOf(number));
    pulls.known(ids);
    await settle();
    expect([...pulls.known(ids).values()].map(({ asked }) => asked?.map(({ login, name }) => [login, name]))).toEqual([[], [['sam-o', 'Sam Ortiz']], [['sam-o', 'Sam Ortiz']]]);
  });
});

describe('how often GitHub is asked', () => {
  it('starts with twenty, grows up to fifty while answers are fast, and asks about none twice', async () => {
    const all = upTo(120);
    const github = new StandInGitHub(...all.map((number) => pullAtGitHub(number)));
    const { pulls, settle } = bench(github);
    pulls.hear('studio', sights(...all.map((number) => sight(number))));
    const ids = all.map((number) => idOf(number));
    pulls.known(ids);
    await settle(200);
    // Somebody who goes on looking holds nothing up.
    pulls.known(ids);
    await settle(200);
    expect(github.questions).toHaveLength(1);
    await settle(2_000);
    expect(github.questions.map((one) => one.length)).toEqual([20, 40, 50, 10]);
    expect(new Set(github.questions.flat()).size).toBe(120);
    pulls.known(ids);
    await settle(10 * MINUTE_MS);
    expect(github.questions).toHaveLength(4);
  });

  it('asks about what is over only when somebody looks at it, and then once, also after a restart', async () => {
    const github = new StandInGitHub(mergedAtGitHub(7), pullAtGitHub(8, { state: 'CLOSED', closedAt: at('09:00') }));
    const { pulls, db, settle } = bench(github);
    const over = sights(sight(7, MERGED), sight(8, { state: 'closed', closedAt: at('09:00') }));
    pulls.hear('studio', over);
    pulls.known(over.keys());
    await settle(MINUTE_MS);
    expect(github.questions).toEqual([]);
    pulls.known(over.keys(), { inFull: true });
    await settle(MINUTE_MS);
    expect(github.questions).toEqual([[7, 8]]);
    pulls.close();
    const later = bench(github, { db });
    expect(later.pulls.known(over.keys(), { inFull: true }).get(idOf(7))).toMatchObject({ state: 'merged', openedAt: at('08:00') });
    later.pulls.hear('studio', over);
    await later.settle(24 * 60 * MINUTE_MS);
    expect(github.questions).toHaveLength(1);
  });

  it('asks again once for each time it moved, and not because its tests ended', async () => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7)));
    of(7);
    await settle(MINUTE_MS);
    pulls.hear('studio', sights(sight(7, { checks: 'failing', seenAt: at('09:32') })));
    await settle(MINUTE_MS);
    expect(github.questions).toHaveLength(1);
    // GitHub's own answer does not say that it moved, and is not asked for again and again.
    pulls.hear('studio', sights(sight(7, { movedAt: at('09:33'), seenAt: at('09:33') })));
    await settle(10 * MINUTE_MS);
    expect(github.questions).toHaveLength(2);
    // An agent that writes comment after comment is worth one question every twenty seconds.
    for (const second of upTo(60)) {
      pulls.hear('studio', sights(sight(7, { movedAt: `2026-12-24T09:45:${String(second - 1).padStart(2, '0')}.000Z`, seenAt: at('09:46') })));
      await settle(1_000);
    }
    expect(github.questions.length).toBeLessThanOrEqual(6);
  });

  it('asks one question about several that T3 sees move one after the other', async () => {
    const all = upTo(6);
    const github = new StandInGitHub(...all.map((number) => pullAtGitHub(number)));
    const { pulls, settle } = bench(github);
    pulls.hear('studio', sights(...all.map((number) => sight(number))));
    pulls.known(all.map((number) => idOf(number)));
    await settle(MINUTE_MS);
    for (const number of all) {
      pulls.hear('studio', sights(sight(number, { movedAt: at('09:32'), seenAt: at('09:32') })));
      await settle(400);
    }
    await settle(MINUTE_MS);
    expect(github.questions).toEqual([all, all]);
  });

  it('asks for the last word when one lands', async () => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7)));
    of(7);
    await settle(MINUTE_MS);
    github.put({ ...mergedAtGitHub(7), opinions: { nodes: [review('APPROVED', person('lee-park'), '09:19')] } });
    pulls.hear('studio', sights(sight(7, MERGED)));
    await settle(60 * MINUTE_MS);
    expect([github.questions.length, of(7)?.reviews?.[0].said]).toEqual([2, 'approved']);
  });

  it('asks only a few times more when GitHub does not work out whether there is a conflict', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { mergeable: 'UNKNOWN' }));
    const { of, settle } = bench(github);
    of(7);
    await settle(14 * MINUTE_MS);
    expect([of(7)?.conflict, github.questions.length]).toEqual([null, 4]);
  });

  it('looks after a quarter of an hour at an open one that nobody else looks at, and sooner while its tests run', async () => {
    const github = new StandInGitHub(pullAtGitHub(7), pullAtGitHub(8));
    const { pulls, settle } = bench(github, { follows: (_machine, id) => id === idOf(8) });
    // T3 looked at 7 when its thread was still open, and goes on looking at 8.
    pulls.hear('studio', sights(sight(7), sight(8)));
    pulls.known([idOf(7), idOf(8)]);
    await settle(14 * MINUTE_MS);
    expect(github.questions).toEqual([[7, 8]]);
    github.put(pullAtGitHub(7, { tests: 'PENDING' }));
    await settle(2 * MINUTE_MS);
    expect(github.questions.slice(1)).toEqual([[7]]);
    await settle(2 * MINUTE_MS);
    expect(github.questions.slice(1)).toEqual([[7], [7]]);
    github.put(pullAtGitHub(7));
    await settle(40 * MINUTE_MS);
    // Within an hour it looks at the other one too, in case that T3 has no login at GitHub any more.
    expect(github.questions.flat().filter((number) => number === 8)).toHaveLength(1);
    await settle(5 * MINUTE_MS);
    expect(github.questions.flat().filter((number) => number === 8)).toHaveLength(2);
  });

  it('asks about one that has left the list of open ones', async () => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const { pulls, of, settle } = bench(github);
    pulls.takeBoard([board({})]);
    expect(of(7)).toMatchObject({ state: 'open', checks: 'passing', conflict: false });
    await settle(2 * MINUTE_MS);
    pulls.takeBoard([board({})]);
    await settle(2 * MINUTE_MS);
    expect(github.questions).toHaveLength(1);
    github.put(mergedAtGitHub(7));
    pulls.takeBoard([board()]);
    await settle(MINUTE_MS);
    expect([github.questions.length, of(7)?.state]).toEqual([2, 'merged']);
  });

  it('asks once about an open one that the list lacks for another reason', async () => {
    const github = new StandInGitHub(pullAtGitHub(7), pullAtGitHub(8, { repository: 'northwind/app' }));
    const { pulls, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7), sight(8, { url: urlOf(8, 'northwind/app'), repository: 'northwind/app' })));
    pulls.known([idOf(7), idOf(8, 'northwind/app')]);
    await settle();
    // GitHub's list is a little behind, and the other repository was not read.
    for (const _ of upTo(5)) {
      pulls.takeBoard([board()]);
      await settle(MINUTE_MS);
    }
    expect([github.questions.map((one) => one.length), of(7)?.state]).toEqual([[2, 1], 'open']);
  });

  it('does not ask every twenty seconds when the account cannot see tests and T3 looked before five minutes', async () => {
    const github = new StandInGitHub(pullAtGitHub(7, { updatedAt: at('09:28'), tests: null }));
    const blind: LinkedGitHub['ask'] = async (query) => {
      const answer = (await github.ask(query))!;
      return { ...answer, body: { ...(answer.body as Record<string, unknown>), errors: [{ type: 'FORBIDDEN', path: ['p0', 'pullRequest', 'commits', 'nodes', 0, 'commit', 'statusCheckRollup'], message: 'Resource not accessible' }] } };
    };
    const { pulls, of, settle } = bench(github, { follows: () => false, account: () => ({ generation: 1, route: {} as LinkedGitHub['route'], ask: blind }) });
    pulls.hear('studio', sights(sight(7, { checks: 'none', movedAt: at('09:28'), seenAt: at('09:29') })));
    of(7);
    await settle(14 * MINUTE_MS);
    expect([of(7)?.checks, github.questions.length]).toEqual([null, 2]);
    // After the look at 09:33, the usual quarter-hour rule takes over.
    await settle(5 * MINUTE_MS);
    expect(github.questions).toHaveLength(3);
  });

  it('asks nothing while no page is open', async () => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const { pulls, isOpen, of, settle } = bench(github);
    isOpen.page = false;
    pulls.hear('studio', sights(sight(7)));
    of(7);
    await settle(60 * MINUTE_MS);
    expect(github.questions).toEqual([]);
    isOpen.page = true;
    of(7);
    await settle();
    expect(github.questions).toEqual([[7]]);
  });
});

describe('whom GitHub answers', () => {
  const named = { workspaces: [{ id: 'northwind', label: 'Northwind', githubRepos: ['northwind/shop'] }], operatorNames: [], prReviewerRules: [] } as unknown as KnownPullsDependencies['config'];

  it('asks through the GitHub CLI about what the settings file names, and through the account about the rest', async () => {
    const [cli, account] = [new StandInGitHub(pullAtGitHub(7)), new StandInGitHub(pullAtGitHub(8, { repository: 'dana/notes' }))];
    const { pulls, settle } = bench(account, { config: named, ghApi: (_path, _signal, query) => cli.ask(query!) });
    pulls.known([idOf(7), idOf(8, 'dana/notes')]);
    await settle();
    expect([cli.questions, account.questions]).toEqual([[[7]], [[8]]]);
    // Only that program has the right to say what a team is called.
    expect([cli.queries[0].includes('on Team'), account.queries[0].includes('on Team')]).toEqual([true, false]);
  });

  it.each<[string, LinkedHttpResponse | null]>([['is not on this computer', null], ['has no login', { status: 401, body: null }]])('asks the account about everything while the GitHub CLI %s', async (_what, answer) => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const ghApi = vi.fn(async () => answer);
    const { pulls, of, settle } = bench(github, { config: named, ghApi });
    pulls.known([idOf(7)]);
    await settle(2_000);
    expect([ghApi.mock.calls.length, github.questions, of(7)?.state]).toEqual([1, [[7]], 'open']);
  });

  it('asks without the names of teams when the login of the GitHub CLI may not read them', async () => {
    const cli = new StandInGitHub(pullAtGitHub(7, { asked: [{ __typename: 'Team' }] }));
    cli.instead = () => ({ status: 200, body: { errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'Your token has not been granted the required scopes to execute this query.' }] } });
    const { of, warn, settle } = bench(new StandInGitHub(), { config: named, ghApi: (_path, _signal, query) => cli.ask(query!) });
    of(7);
    await settle();
    expect(cli.queries.map((query) => query.includes('on Team'))).toEqual([true, false]);
    expect(of(7)?.asked).toEqual([{ login: null, name: null, kind: 'team', since: null }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks the account about one that the login of the GitHub CLI may not see', async () => {
    const [cli, account] = [new StandInGitHub(), new StandInGitHub(pullAtGitHub(7))];
    const { pulls, of, settle } = bench(account, { config: named, ghApi: (_path, _signal, query) => cli.ask(query!) });
    pulls.known([idOf(7), idOf(8)]);
    await settle(2_000);
    expect([of(7)?.state, of(8), cli.questions, account.questions]).toEqual(['open', undefined, [[7, 8]], [[7, 8]]]);
    // From then on it asks the one that can, and about the other one again after an hour.
    await settle(61 * MINUTE_MS);
    expect([cli.questions.slice(1), account.questions.slice(1).flat().filter((number) => number === 8)]).toEqual([[[8]], [8]]);
  });

  it('forgets what an account said once it is disconnected, and drops what it says after that', async () => {
    const github = new StandInGitHub(pullAtGitHub(7), pullAtGitHub(8));
    const { pulls, news, db, connect, of, settle } = bench(github);
    pulls.hear('studio', sights(sight(7)));
    pulls.known([idOf(7), idOf(8)]);
    await settle();
    expect(of(8)?.state).toBe('open');
    news.mockClear();
    github.instead = () => new Promise((answer) => setTimeout(() => answer({ status: 200, body: { data: { p0: { pullRequest: pullAtGitHub(9) } } } }), 5_000));
    pulls.known([idOf(9)]);
    await settle();
    connect(null);
    expect([of(7)?.reviews, of(8)]).toEqual([null, undefined]);
    await settle(MINUTE_MS);
    expect([of(9), news.mock.calls[0][0]]).toEqual([undefined, new Set([idOf(7), idOf(8)])]);
    expect(db.db.prepare('SELECT id, known FROM known_pulls').all()).toEqual([{ id: idOf(7), known: expect.stringContaining('"told":null') }]);
  });

  it('keeps it while the account waits for a new sign-in', async () => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const { pulls, connect, of, settle } = bench(github);
    pulls.known([idOf(7)]);
    await settle();
    connect({ generation: 1, route: {} as LinkedGitHub['route'] });
    await settle(60 * MINUTE_MS);
    expect([of(7)?.state, github.questions.length]).toEqual(['open', 1]);
  });

  it('asks about half as many after a while when GitHub does not answer', async () => {
    const all = upTo(50);
    const github = new StandInGitHub(...all.map((number) => pullAtGitHub(number)));
    const { pulls, warn, settle } = bench(github);
    github.instead = async () => ({ status: 502, body: null });
    pulls.known(all.map((number) => idOf(number)));
    await settle(10_000);
    expect(github.questions.map((one) => one.length)).toEqual([20]);
    expect(warn.mock.calls).toEqual([[{ reason: 'answered with HTTP 502', pulls: 20 }]]);
    await settle(MINUTE_MS);
    expect(github.questions.map((one) => one.length)).toEqual([20, 10, 20, 20]);
  });

  it('begins with twenty, doubles only after a fast answer, and keeps the halved size for later questions', async () => {
    const [cli, account] = [
      new StandInGitHub(...upTo(50).map((number) => pullAtGitHub(number))),
      new StandInGitHub(...upTo(10).map((number) => pullAtGitHub(number, { repository: 'dana/notes' }))),
    ];
    const sizes: number[] = [];
    let delayMs = 10_000;
    const slow = (source: StandInGitHub) => async (query: string) => {
      sizes.push(query.match(/pullRequest\(number:/g)?.length ?? 0);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return source.ask(query);
    };
    const { pulls, settle } = bench(account, {
      config: named,
      account: () => ({ generation: 1, route: {} as LinkedGitHub['route'], ask: slow(account) }),
      ghApi: (_path, _signal, query) => {
        // The second question is lost; every other one takes 10 s, too slow to grow.
        if (sizes.length === 1) {
          sizes.push(query!.match(/pullRequest\(number:/g)?.length ?? 0);
          return new Promise((_resolve, reject) => setTimeout(() => reject(new DOMException('gh took too long', 'TimeoutError')), 20_000));
        }
        return slow(cli)(query!);
      },
    });
    pulls.known([...upTo(50).map((number) => idOf(number)), ...upTo(10).map((number) => idOf(number, 'dana/notes'))]);
    await settle(3 * MINUTE_MS);
    expect(sizes).toEqual([20, 20, 10, 10, 10, 10]);
    // A small fast question afterwards does not grow the remembered size back up.
    cli.put(...upTo(18).map((number) => pullAtGitHub(100 + number)));
    delayMs = 1_000;
    pulls.known([101, 102, 103].map((number) => idOf(number)));
    await settle(MINUTE_MS);
    delayMs = 10_000;
    pulls.known(upTo(15).map((number) => idOf(103 + number)));
    await settle(MINUTE_MS);
    expect(sizes.slice(6)).toEqual([3, 10, 5]);
  });

  it('keeps pull requests of a lost question as not known yet and asks again, never counting them as unseen', async () => {
    const [cli, account] = [new StandInGitHub(...upTo(20).map((number) => pullAtGitHub(number))), new StandInGitHub()];
    let lost = true;
    const { pulls, of, settle } = bench(account, {
      config: named,
      ghApi: (_path, _signal, query) => {
        if (lost) {
          lost = false;
          return new Promise((_resolve, reject) => setTimeout(() => reject(new DOMException('gh took too long', 'TimeoutError')), 20_000));
        }
        return cli.ask(query!);
      },
    });
    const ids = upTo(20).map((number) => idOf(number));
    pulls.known(ids);
    await settle(25_000);
    expect([of(1), account.questions]).toEqual([undefined, []]);
    // Asked again well before the one-hour unseen wait, through the same CLI, and never sent to the other account.
    await settle(MINUTE_MS);
    expect([account.questions, cli.questions.map((one) => one.length)]).toEqual([[], [10, 10]]);
    expect(ids.every((id) => pulls.known([id]).get(id)?.state === 'open')).toBe(true);
  });

  it('reports when a question took longer than 20 seconds', async () => {
    const github = new StandInGitHub(...upTo(20).map((number) => pullAtGitHub(number)));
    github.instead = () => new Promise((_resolve, reject) => setTimeout(() => reject(new DOMException('gh took too long', 'TimeoutError')), 20_000));
    const { pulls, warn, settle } = bench(github);
    pulls.known(upTo(20).map((number) => idOf(number)));
    await settle(25_000);
    expect(warn.mock.calls).toEqual([[{ reason: 'took longer than 20 seconds', pulls: 20 }]]);
  });

  it('leaves one alone for longer each time when GitHub has trouble with it only', async () => {
    const github = new StandInGitHub(pullAtGitHub(7), pullAtGitHub(8));
    const { pulls, of, settle } = bench(github);
    const trouble = (query: string) => ({ status: 200, body: { data: Object.fromEntries([...query.matchAll(/(p\d+): repository[^)]*\) \{ pullRequest\(number: (\d+)/g)].map(([, alias, number]) => [alias, { pullRequest: number === '8' ? null : pullAtGitHub(Number(number)) }])), errors: [{ message: 'Something went wrong while executing your query.' }] } });
    github.instead = () => trouble(github.queries.at(-1)!);
    pulls.known([idOf(7), idOf(8)]);
    await settle();
    expect([of(7)?.state, of(8)]).toEqual(['open', undefined]);
    for (let i = 0; i < 360; i++) {
      github.instead = () => trouble(github.queries.at(-1)!);
      await settle(10_000);
    }
    const asked = github.questions.flat().filter((number) => number === 8).length;
    expect(asked).toBeGreaterThan(4);
    expect(asked).toBeLessThan(12);
  });

  it('leaves GitHub alone as long as it asks to be, and when few questions are left', async () => {
    const github = new StandInGitHub(pullAtGitHub(7), pullAtGitHub(8));
    const { pulls, settle } = bench(github);
    github.instead = async () => ({ status: 429, body: null, retryAfterMs: 10 * MINUTE_MS });
    pulls.known([idOf(7)]);
    await settle(9 * MINUTE_MS);
    expect(github.questions).toHaveLength(1);
    // From 09:40 on it may, and then it has few left until 10:00.
    github.remaining = 499;
    await settle(2 * MINUTE_MS);
    expect(github.questions).toHaveLength(2);
    pulls.known([idOf(8)]);
    await settle(18 * MINUTE_MS);
    expect(github.questions).toHaveLength(2);
    await settle(2 * MINUTE_MS);
    expect(github.questions.at(-1)).toContain(8);
  });

  it('keeps the reset time when GraphQL says the questions are used up, and counts none as failed', async () => {
    const all = upTo(20);
    const github = new StandInGitHub(...all.map((number) => pullAtGitHub(number)));
    const { pulls, settle } = bench(github);
    github.instead = async () => ({ status: 200, body: { data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }, retryAfterMs: 10 * MINUTE_MS });
    pulls.known(all.map((number) => idOf(number)));
    await settle(9 * MINUTE_MS);
    expect(github.questions).toHaveLength(1);
    await settle(2 * MINUTE_MS);
    expect(github.questions.map((one) => one.length)).toEqual([20, 20]);
    // A single pull request that hits the limit repeatedly is not held back past the reset time.
    const single = new StandInGitHub(pullAtGitHub(7));
    const one = bench(single);
    one.pulls.known([idOf(7)]);
    for (let i = 0; i < 5; i++) {
      single.instead = async () => ({ status: 200, body: { data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }, retryAfterMs: 2 * MINUTE_MS });
      await one.settle(i === 0 ? 1_000 : 2 * MINUTE_MS);
    }
    await one.settle(2 * MINUTE_MS);
    expect([single.questions.length, one.of(7)?.state]).toEqual([6, 'open']);
  });

  it('asks once an hour about one that GitHub does not show, and at once with another account', async () => {
    const github = new StandInGitHub();
    const { pulls, connect, settle } = bench(github);
    pulls.known([idOf(7)]);
    await settle(59 * MINUTE_MS);
    expect(github.questions).toEqual([[7]]);
    await settle(2 * MINUTE_MS);
    expect(github.questions).toEqual([[7], [7]]);
    connect({ generation: 2, route: {} as LinkedGitHub['route'], ask: github.ask });
    pulls.known([idOf(7)]);
    await settle(MINUTE_MS);
    expect(github.questions).toHaveLength(3);
  });
});

describe('what the T3 of each machine said', () => {
  it('goes by the thread that it looked at last', () => {
    const { pulls, of } = bench(new StandInGitHub());
    pulls.hear('studio', sights(sight(7, { checks: 'failing', seenAt: at('09:20') })));
    // An old thread that names the same pull request changes.
    pulls.hear('studio', sights(sight(7, { seenAt: at('09:10') })));
    expect(of(7)?.checks).toBe('failing');
  });

  it('stays when the machine is away, also after a restart, and goes with the machine', async () => {
    const { pulls, db, of, settle, connect } = bench(new StandInGitHub());
    connect(null);
    pulls.hear('studio', sights(sight(7), sight(8)));
    pulls.hear('laptop', sights(sight(8, { title: 'From the laptop', seenAt: at('09:20') })));
    // Nobody asked for the one that is not kept.
    of(7);
    of(8);
    pulls.hear('studio', sights(sight(9)));
    await settle();
    pulls.close();
    const later = bench(new StandInGitHub(), { db, account: () => null });
    expect([later.of(7)?.title, later.of(8)?.title, later.of(9)]).toEqual(['Change 7', 'From the laptop', undefined]);
    later.pulls.forget('laptop');
    expect([later.of(7)?.title, later.of(8)?.title]).toEqual(['Change 7', 'Change 8']);
    later.pulls.forget('studio');
    expect([later.of(7), later.of(8)]).toEqual([undefined, undefined]);
    await later.settle();
    expect(db.db.prepare('SELECT id FROM known_pulls').all()).toEqual([]);
  });

  it('goes from the table too when nobody asked for it since the start', async () => {
    const { pulls, db, settle } = bench(new StandInGitHub(pullAtGitHub(7)));
    const rows = () => db.db.prepare('SELECT id FROM known_pulls ORDER BY id').all().map((row) => (row as { id: string }).id);
    pulls.hear('studio', sights(sight(8)));
    pulls.known([idOf(7), idOf(8)]);
    await settle();
    pulls.close();
    expect(rows()).toEqual([idOf(7), idOf(8)]);
    // The account that spoke of 7 was disconnected, and then the machine that spoke of 8.
    const later = bench(new StandInGitHub(), { db, account: () => null });
    later.pulls.takeBoard([]);
    await later.settle();
    expect(rows()).toEqual([idOf(8)]);
    later.pulls.forget('studio');
    await later.settle();
    expect(rows()).toEqual([]);
  });
});
