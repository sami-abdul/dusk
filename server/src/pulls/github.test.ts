import { pullBuild } from '@dusk/shared/types';
import { describe, expect, it } from 'vitest';
import { askedAt, bot, person, pullAtGitHub, readyAt, review, StandInGitHub } from '../__tests__/fixtures/github-pulls.js';
import { addressOf, NoTeamNames, questionAbout, readAnswers, type PullAnswer } from './github.js';

const idOf = (number: number, repository = 'northwind/shop') => pullBuild(`https://github.com/${repository}/pull/${number}`);
const SEEN = '2026-12-24T09:30:00.000Z';

async function answersFor(github: StandInGitHub, ...ids: string[]) {
  const pulls = ids.map((id) => addressOf(id)!);
  return readAnswers((await github.ask(questionAbout(pulls)))!.body, pulls, SEEN);
}
const read = async (more: Parameters<typeof pullAtGitHub>[1]): Promise<PullAnswer> => (await answersFor(new StandInGitHub(pullAtGitHub(7, more)), idOf(7))).found.get(idOf(7))!;

describe('what GitHub says of pull requests', () => {
  it('knows which ones are on GitHub', () => {
    expect(addressOf(idOf(7))).toEqual({ id: idOf(7), owner: 'northwind', name: 'shop', number: 7 });
    expect(addressOf(pullBuild('https://www.github.com/Northwind/shop.js/pull/7/files'))).toMatchObject({ name: 'shop.js', number: 7 });
    for (const url of ['https://gitlab.com/northwind/shop/-/merge_requests/7', 'https://github.northwind.example/a/b/pull/7', 'https://github.com/northwind/sh"op/pull/7', 'no address']) {
      expect(addressOf(pullBuild(url))).toBeNull();
    }
  });

  it('asks for the name of a team only when it may', () => {
    const pulls = [addressOf(idOf(7))!];
    expect(questionAbout(pulls)).not.toMatch(/on \w*Team/);
    expect(questionAbout(pulls, true)).toContain('... on Team { teamName: name } ... on EnterpriseTeam { teamName: name }');
    expect(() => readAnswers({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'Your token has not been granted the required scopes to execute this query.' }] }, pulls, SEEN)).toThrow(NoTeamNames);
  });

  it('reads one in full', async () => {
    const lee = person('lee-park', 'Lee Park');
    expect(await read({
      title: 'Pay by `card`\n**now**', body: 'Round 1: 2 found (2 low), 2 fixed.\n<!-- review-loop round=1 head=4f9165a result=clean -->', mergeable: 'CONFLICTING', reviewDecision: 'REVIEW_REQUIRED', tests: 'PENDING',
      asked: [lee, { __typename: 'Team', teamName: 'Payments' }], events: [askedAt(lee, '08:10'), readyAt('08:20'), askedAt({ __typename: 'Team', teamName: 'Payments' }, '08:30'), askedAt(lee, '08:40')],
      comments: [review('COMMENTED', bot('review-bot'), '08:50')],
    })).toEqual({
      url: 'https://github.com/northwind/shop/pull/7', repository: 'northwind/shop', number: 7, title: 'Pay by card now', branch: 'feat/change-7', commit: 'first', state: 'open', draft: false,
      author: { login: 'dana-reyes', name: 'Dana Reyes', kind: 'person' }, checks: 'running', conflict: true, decision: 'required',
      movedAt: '2026-12-24T09:00:00.000Z', mergedAt: null, closedAt: null, seenAt: SEEN, openedAt: '2026-12-24T08:00:00.000Z', readyAt: '2026-12-24T08:20:00.000Z',
      asked: [{ login: 'lee-park', name: 'Lee Park', kind: 'person', since: '2026-12-24T08:40:00.000Z' }, { login: null, name: 'Payments', kind: 'team', since: '2026-12-24T08:30:00.000Z' }],
      reviews: [{ login: 'review-bot', name: null, kind: 'agent', said: 'commented', at: '2026-12-24T08:50:00.000Z', url: 'https://github.com/northwind/shop/pull/7#pullrequestreview-0850' }],
      rounds: { count: 1, found: 2, fixed: 2 },
    });
  });

  it('names a reviewer once, with an opinion before the comment that came after it', async () => {
    const [lee, sam] = [person('lee-park', 'Lee Park'), person('sam-ortiz')];
    const { reviews, decision } = await read({
      opinions: [review('APPROVED', lee, '08:20'), review('DISMISSED', sam, '08:30')],
      comments: [review('COMMENTED', lee, '08:50'), review('COMMENTED', sam, '08:40'), review('COMMENTED', person('dana-reyes'), '08:55'), review('COMMENTED', bot('review-bot'), '08:10')],
    });
    // The author's own is none, and one that was taken back leaves what they wrote.
    expect(reviews.map(({ login, said, at }) => [login, said, at?.slice(11, 16)])).toEqual([['sam-ortiz', 'commented', '08:40'], ['lee-park', 'approved', '08:20'], ['review-bot', 'commented', '08:10']]);
    // The repository wants no review, and an approval is one all the same.
    expect(decision).toBe('approved');
  });

  it.each([
    [{ tests: null }, { checks: 'none' }], [{ tests: 'ERROR' }, { checks: 'failing' }], [{ tests: 'EXPECTED' }, { checks: 'running' }], [{ tests: 'ODD' }, { checks: null }], [{ commits: null }, { checks: null }],
    [{ mergeable: 'UNKNOWN' }, { conflict: null }], [{ reviewDecision: 'APPROVED' }, { decision: 'approved' }], [{}, { decision: 'none', conflict: false }],
    [{ opinions: [review('CHANGES_REQUESTED', person('lee-park'), '08:20')] }, { decision: 'changes' }],
    // Somebody was asked whom this account may not see.
    [{ reviewRequests: { nodes: [{ requestedReviewer: null }] }, events: [askedAt(null, '08:10')] }, { asked: [{ login: null, name: null, kind: 'team', since: '2026-12-24T08:10:00.000Z' }] }],
    [{ isDraft: true }, { draft: true, readyAt: null }], [{ author: null }, { author: null }], [{ asked: [person('lee-park')] }, { asked: [{ login: 'lee-park', since: null }] }],
    [{ state: 'MERGED', mergedAt: '2026-12-24T09:00:00Z', closedAt: '2026-12-24T09:00:00Z' }, { state: 'merged', mergedAt: '2026-12-24T09:00:00.000Z' }],
  ])('reads %j as %j', async (said, expected) => {
    expect(await read(said)).toMatchObject(expected);
  });

  it('tells one that it may not see from one that GitHub had trouble with', async () => {
    const github = new StandInGitHub(pullAtGitHub(7));
    const [seven, eight, nine] = [idOf(7), idOf(8), idOf(9)];
    expect(await answersFor(github, eight, seven)).toMatchObject({ found: new Map([[seven, expect.objectContaining({ number: 7 })]]), missing: [eight], left: { remaining: 4_000 } });
    const pulls = [seven, nine].map((id) => addressOf(id)!);
    const body = { data: { p0: { pullRequest: pullAtGitHub(7) }, p1: null }, errors: [{ message: 'Something went wrong while executing your query.', path: ['p1'] }] };
    expect(readAnswers(body, pulls, SEEN)).toMatchObject({ missing: [], left: null });
  });

  it('does not take tests that the account may not see for none', () => {
    const pulls = [idOf(7), idOf(8)].map((id) => addressOf(id)!);
    const body = {
      data: { viewer: { login: 'dana-reyes' }, p0: { pullRequest: pullAtGitHub(7, { tests: null }) }, p1: { pullRequest: pullAtGitHub(8, { tests: null }) } },
      errors: [{ type: 'FORBIDDEN', path: ['p1', 'pullRequest', 'commits', 'nodes', 0, 'commit', 'statusCheckRollup'], message: 'Resource not accessible by personal access token' }],
    };
    const { found, missing, viewer } = readAnswers(body, pulls, SEEN);
    expect([...found.values()].map(({ number, checks }) => [number, checks])).toEqual([[7, 'none'], [8, null]]);
    expect([missing, viewer]).toEqual([[], 'dana-reyes']);
  });

  it.each([[null], ['<html>'], [{ errors: [{ message: 'Bad credentials' }] }], [{ data: null, errors: [{ type: 'RATE_LIMITED' }] }]])('takes %j for no answer', (body) => {
    expect(() => readAnswers(body, [addressOf(idOf(7))!], SEEN)).toThrow();
  });
});
