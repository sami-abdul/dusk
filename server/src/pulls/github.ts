import { readReviewRounds } from '../adapters/review-rounds.js';
import { USUAL_WAIT_MS } from '../connectors/sign-in/http.js';
import { LESS_OFTEN } from '../connectors/sign-in/words.js';
import { list, ReadStopped, rec, str, UNREADABLE } from '../linked-accounts/ask.js';
import type { KnownPull, PullAsked, PullPerson, PullReview, PullSight } from './types.js';
import { lineOf, momentOf, webUrl } from './words.js';

/*
 * What only GitHub knows of a pull request: who was asked for a review, who said what and when, and when it was opened.
 * One question is about several of them, and each has a part of the answer for itself.
 */

/** What GitHub itself said of one. */
export interface PullAnswer extends PullSight, Pick<KnownPull, 'rounds' | 'openedAt' | 'readyAt'> {
  asked: PullAsked[];
  reviews: PullReview[];
  /** Its last commit. */
  commit: string | null;
}

/** So many go into one question. */
export const MOST_AT_ONCE = 50;

export interface PullAddress {
  id: string;
  owner: string;
  name: string;
  number: number;
}

/** Where on GitHub an ID leads. Null for one of another host. */
export function addressOf(id: string): PullAddress | null {
  const [, owner, name, number] = /^pull:https:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d{1,9})$/.exec(id) ?? [];
  return number ? { id, owner, name, number: Number(number) } : null;
}

/** The name of a team takes the right to read organizations. GitHub answers nothing at all to an account without it. */
const TEAM = '... on Team { teamName: name } ... on EnterpriseTeam { teamName: name }';
/** Somebody was asked whom this account may not see. That is most likely a team. */
const UNSEEN: PullPerson = { login: null, name: null, kind: 'team' };
/** A question for the names of teams from a login that may not read them. */
export class NoTeamNames extends ReadStopped {
  constructor() {
    super(UNREADABLE);
  }
}

/** The question about these. `withTeams` also asks what a team is called. */
export function questionAbout(pulls: readonly PullAddress[], withTeams = false): string {
  return `
  query {
    viewer { login }
    rateLimit { remaining resetAt }
    ${pulls.map(({ owner, name, number }, i) => `p${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${number}) { ...pull } }`).join('\n    ')}
  }
  fragment who on Actor { __typename login ... on User { name } }
  fragment reviewer on RequestedReviewer { __typename ... on User { login name } ... on Mannequin { login name } ... on Bot { login } ${withTeams ? TEAM : ''} }
  fragment said on PullRequestReview { state submittedAt url author { ...who } }
  fragment pull on PullRequest {
    url number title headRefName headRefOid isDraft state createdAt updatedAt mergedAt closedAt mergeable reviewDecision body
    repository { nameWithOwner }
    author { ...who }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
    reviewRequests(first: 30) { nodes { requestedReviewer { ...reviewer } } }
    opinions: latestOpinionatedReviews(first: 30) { nodes { ...said } }
    comments: latestReviews(first: 30) { nodes { ...said } }
    timelineItems(last: 60, itemTypes: [REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) {
      nodes { __typename ... on ReviewRequestedEvent { createdAt requestedReviewer { ...reviewer } } ... on ReadyForReviewEvent { createdAt } }
    }
  }`;
}

const nodes = (connection: unknown) => list(rec(connection).nodes).map(rec);

/** Who somebody is. An account that is gone goes by the name that GitHub gives it. */
export function personOf(raw: unknown): PullPerson {
  const who = rec(raw);
  const kind = str(who.__typename) ?? '';
  if (kind.endsWith('Team')) return { login: null, name: lineOf(str(who.teamName), 80), kind: 'team' };
  return { login: str(who.login) ?? 'ghost', name: lineOf(str(who.name), 80), kind: kind === 'Bot' ? 'agent' : 'person' };
}

const isSame = (one: PullPerson, other: PullPerson | null) => one.kind === other?.kind && one.login === other.login && one.name === other.name;

export const OPINIONS: Readonly<Record<string, PullReview['said']>> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented' };
const STATES: Readonly<Record<string, PullSight['state']>> = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };
const CHECKS: Readonly<Record<string, PullSight['checks']>> = { SUCCESS: 'passing', FAILURE: 'failing', ERROR: 'failing', PENDING: 'running', EXPECTED: 'running' };
const DECISIONS: Readonly<Record<string, PullSight['decision']>> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'required' };

/** How the tests of the last commit stand. `rollup` is null when it has none, and nobody knows when it is not there. */
export const checksOf = (rollup: unknown): PullSight['checks'] => (rollup === null ? 'none' : CHECKS[str(rec(rollup).state) ?? ''] ?? null);

/** What came of the reviews. A repository that wants none has no decision, and what people said counts all the same. */
export function decisionOf(decision: unknown, said: readonly PullReview['said'][]): PullSight['decision'] {
  return str(decision) ? DECISIONS[str(decision)!] ?? null : said.includes('changes') ? 'changes' : said.includes('approved') ? 'approved' : 'none';
}

/** What everybody but the author said last. A review that was taken back counts no more, but a comment beside it does. */
function reviewsOf(pull: Record<string, unknown>, author: PullPerson | null): PullReview[] {
  const byWhom = new Map<string, PullReview>();
  for (const review of [...nodes(pull.opinions), ...nodes(pull.comments)]) {
    const [by, said] = [personOf(review.author), OPINIONS[str(review.state) ?? '']];
    if (!said || by.login === author?.login || byWhom.has(by.login!)) continue;
    byWhom.set(by.login!, { ...by, said, at: momentOf(review.submittedAt), url: webUrl(review.url) });
  }
  return [...byWhom.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}

function read(raw: unknown, seenAt: string, hasTests: boolean): PullAnswer | null {
  const pull = rec(raw);
  const [url, number, state] = [webUrl(pull.url), pull.number, STATES[str(pull.state) ?? '']];
  const repository = str(rec(pull.repository).nameWithOwner);
  if (!url || typeof number !== 'number' || !state || !repository) return null;
  const author = pull.author ? personOf(pull.author) : null;
  const events = nodes(pull.timelineItems);
  const reviewerOf = ({ requestedReviewer }: Record<string, unknown>) => (requestedReviewer ? personOf(requestedReviewer) : UNSEEN);
  const asked = events.filter(({ __typename }) => __typename === 'ReviewRequestedEvent').map((one) => ({ who: reviewerOf(one), at: momentOf(one.createdAt) }));
  const reviews = reviewsOf(pull, author);
  const openedAt = momentOf(pull.createdAt);
  const ready = events.filter(({ __typename }) => __typename === 'ReadyForReviewEvent').at(-1);
  const draft = pull.isDraft === true;
  return {
    url, number, repository, state, draft, author, reviews, openedAt, seenAt,
    title: lineOf(str(pull.title)), branch: str(pull.headRefName), commit: str(pull.headRefOid),
    checks: hasTests ? checksOf(nodes(pull.commits).map(({ commit }) => rec(commit).statusCheckRollup)[0]) : null,
    conflict: pull.mergeable === 'CONFLICTING' ? true : pull.mergeable === 'MERGEABLE' ? false : null,
    decision: decisionOf(pull.reviewDecision, reviews.map(({ said }) => said)),
    movedAt: momentOf(pull.updatedAt), mergedAt: momentOf(pull.mergedAt), closedAt: momentOf(pull.closedAt),
    asked: nodes(pull.reviewRequests).map((one) => {
      const who = reviewerOf(one);
      return { ...who, since: asked.filter((one) => isSame(who, one.who)).at(-1)?.at ?? null };
    }),
    readyAt: draft ? null : momentOf(ready?.createdAt) ?? openedAt,
    rounds: readReviewRounds(str(pull.body) ?? ''),
  };
}

export interface ReadAnswers {
  /** By the IDs that were asked for. */
  found: Map<string, PullAnswer>;
  /** Those that this account cannot see, or that are not there. */
  missing: string[];
  /** The login that asked. */
  viewer: string | null;
  /** How many questions this account has left for now, and when it has all of them again. */
  left: { remaining: number; resetAt: string } | null;
}

/** Reads one answer. One that GitHub had trouble with is neither found nor missing. */
export function readAnswers(body: unknown, pulls: readonly PullAddress[], seenAt: string): ReadAnswers {
  const errors = list(rec(body).errors).map(rec);
  const data = rec(rec(body).data);
  const has = (which: string) => errors.some(({ type }) => type === which);
  if (!Object.keys(data).length) throw has('RATE_LIMITED') ? new ReadStopped(LESS_OFTEN, null, USUAL_WAIT_MS) : has('INSUFFICIENT_SCOPES') ? new NoTeamNames() : new ReadStopped(UNREADABLE);
  const inTrouble = (some: typeof errors) => new Set(some.map(({ path }) => list(path)[0]));
  const unseen = inTrouble(errors.filter(({ type, path }) => (type === 'NOT_FOUND' || type === 'FORBIDDEN') && list(path).length <= 2));
  // Tests that this account may not see are null as well, as if there were none.
  const untold = inTrouble(errors.filter(({ path }) => list(path).includes('statusCheckRollup')));
  const answers = pulls.map(({ id }, i) => ({ id, answer: read(rec(data[`p${i}`]).pullRequest, seenAt, !untold.has(`p${i}`)), isUnseen: unseen.has(`p${i}`) }));
  const { remaining, resetAt } = rec(data.rateLimit);
  return {
    found: new Map(answers.flatMap(({ id, answer }) => (answer ? [[id, answer]] : []))),
    missing: answers.flatMap(({ id, answer, isUnseen }) => (!answer && isUnseen ? [id] : [])),
    viewer: str(rec(data.viewer).login),
    left: typeof remaining === 'number' && str(resetAt) ? { remaining, resetAt: str(resetAt)! } : null,
  };
}
