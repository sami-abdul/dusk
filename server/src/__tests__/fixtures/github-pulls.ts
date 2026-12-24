import type { LinkedHttpResponse } from '../../linked-accounts/types.js';

/*
 * A stand-in for GitHub's answers about pull requests, in the shape in which GitHub sends them. It answers for those that it
 * was given, has an error for every other one as GitHub has, and notes what it was asked.
 */

const day = (time: string) => `2026-12-24T${time}:00Z`;
export const person = (login: string, name: string | null = null) => ({ __typename: 'User', login, name });
export const bot = (login: string) => ({ __typename: 'Bot', login });
export const review = (state: string, author: object, time: string) => ({ state, submittedAt: day(time), url: `https://github.com/northwind/shop/pull/7#pullrequestreview-${time.replace(':', '')}`, author });
export const askedAt = (requestedReviewer: object | null, time: string) => ({ __typename: 'ReviewRequestedEvent', createdAt: day(time), requestedReviewer });
export const readyAt = (time: string) => ({ __typename: 'ReadyForReviewEvent', createdAt: day(time) });
const nodes = (all: unknown[]) => ({ nodes: all });

interface Made {
  repository?: string;
  tests?: string | null;
  asked?: object[];
  opinions?: object[];
  comments?: object[];
  events?: object[];
  /** Whatever else GitHub says of it. */
  [field: string]: unknown;
}

/** One pull request as GitHub sends it. It is open, was made at 08:00 and moved at 09:00. */
export function pullAtGitHub(number: number, { repository = 'northwind/shop', tests = 'SUCCESS', asked = [], opinions = [], comments = opinions, events = [], ...more }: Made = {}) {
  return {
    url: `https://github.com/${repository}/pull/${number}`, number, title: `Change ${number}`, headRefName: `feat/change-${number}`, headRefOid: 'first', isDraft: false, state: 'OPEN',
    createdAt: day('08:00'), updatedAt: day('09:00'), mergedAt: null, closedAt: null, mergeable: 'MERGEABLE', reviewDecision: null, body: '',
    repository: { nameWithOwner: repository }, author: person('dana-reyes', 'Dana Reyes'),
    commits: nodes([{ commit: { statusCheckRollup: tests && { state: tests } } }]), reviewRequests: nodes(asked.map((requestedReviewer) => ({ requestedReviewer }))),
    opinions: nodes(opinions), comments: nodes(comments), timelineItems: nodes(events), ...more,
  };
}

export class StandInGitHub {
  /** The numbers of each question, in the order in which they were asked about. */
  questions: number[][] = [];
  queries: string[] = [];
  remaining = 4_000;
  /** Whose login it is that asks. */
  viewer: string | null = null;
  /** Answers in place of the next question. */
  instead: (() => LinkedHttpResponse | null | Promise<LinkedHttpResponse | null>) | null = null;
  private readonly pulls = new Map<string, ReturnType<typeof pullAtGitHub>>();

  constructor(...pulls: ReturnType<typeof pullAtGitHub>[]) {
    this.put(...pulls);
  }

  put(...pulls: ReturnType<typeof pullAtGitHub>[]): void {
    for (const one of pulls) this.pulls.set(`${one.repository.nameWithOwner}#${one.number}`.toLowerCase(), one);
  }

  /** Its repository had this name before, and GitHub still answers to that. */
  putUnderOldName(repository: string, pull: ReturnType<typeof pullAtGitHub>): void {
    this.pulls.set(`${repository}#${pull.number}`.toLowerCase(), pull);
  }

  readonly ask = async (query: string): Promise<LinkedHttpResponse | null> => {
    const asked = [...query.matchAll(/(p\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ pullRequest\(number: (\d+)\)/g)];
    this.questions.push(asked.map(([, , , , number]) => Number(number)));
    this.queries.push(query);
    if (this.instead) {
      const answer = this.instead;
      this.instead = null;
      return answer();
    }
    const errors: object[] = [];
    const data = Object.fromEntries(asked.map(([, alias, owner, name, number]) => {
      const pullRequest = this.pulls.get(`${owner}/${name}#${number}`.toLowerCase()) ?? null;
      if (!pullRequest) errors.push({ type: 'NOT_FOUND', path: [alias, 'pullRequest'], message: `Could not resolve to a PullRequest with the number of ${number}.` });
      return [alias, { pullRequest }];
    }));
    return { status: 200, body: { data: { viewer: this.viewer && { login: this.viewer }, rateLimit: { remaining: this.remaining, resetAt: day('10:00') }, ...data }, ...(errors.length ? { errors } : {}) } };
  };
}
