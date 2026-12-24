import { pullBuild } from '@dusk/shared/types';
import { addressOf, type PullAnswer } from './github.js';
import type { KnownPull, PullPerson, PullSight } from './types.js';

/** What GitHub said, and when at the latest the last commit came. A comment moves a pull request as well. */
export type Told = PullAnswer & { commitBy: string | null };

/** What the T3 of a machine saw, and whether that machine is connected and still follows this pull request. */
export interface MachineSight {
  sight: PullSight;
  follows: boolean;
}

/** All that was seen of one pull request. */
export interface Sights {
  /** What the T3 of each machine saw that has it on a thread. */
  t3: Iterable<MachineSight>;
  /** From the list of open ones that the board reads. */
  board: PullSight | null;
  /** What GitHub itself said when it was asked about this one. */
  told: Told | null;
}

/** GitHub starts the tests of a new commit a moment after it. "No tests" holds only from a look this long after the last commit, and only when no other look at that commit saw tests. */
export const TESTS_START_MS = 5 * 60_000;
/** GitHub is asked about each move within seconds. When it has not answered after this, the move counts as others saw it. */
const ANSWER_MS = 2 * 60_000;

/** Whether nothing more is to come. */
export const isOver = ({ state }: Pick<PullSight, 'state'>) => state === 'merged' || state === 'closed';
const order = (a: string | null, b: string | null) => ((a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0);
const isNamed = (one: { login: string | null; name: string | null }, by: { login: string | null; name: string | null }) =>
  by.login && one.login
    ? one.login.toLowerCase() === by.login.toLowerCase()
    : [one.login, one.name].some((name) => name && [by.login, by.name].some((other) => other?.toLowerCase() === name.toLowerCase()));

/**
 * One answer out of all that was seen. What saw the later change counts more, and then what was seen later.
 * `reviewerOf` says who reviews a repository by the settings file.
 *
 * `until` is when time alone makes another answer of the same sights, and `lookAt` when GitHub has to be asked again for one.
 */
export function putTogether(
  id: string, { t3, board, told }: Sights,
  reviewerOf: (repository: string, author: PullPerson | null) => { login: string | null; name: string } | null, now: number,
): { known: KnownPull; until: number; lookAt: number } | null {
  const t3All = [...t3];
  const live = new Set(t3All.filter(({ follows }) => follows).map(({ sight }) => sight));
  const seen = [told, board, ...t3All.map(({ sight }) => sight)].filter((one) => one !== null);
  if (!seen.length) return null;
  // These never change. Each source writes them in its own way, and so they are always from the same one. GitHub gives the
  // new address of a repository that got another name, which is not the one that this pull request goes by.
  const here = addressOf(id);
  const at = seen.find((one) => pullBuild(one.url) === id) ?? (here && { url: id.slice('pull:'.length), repository: `${here.owner}/${here.name}`, number: here.number });
  if (!at) return null;
  const { url, repository, number } = at;
  const idAtGitHub = told && pullBuild(told.url);
  const author = seen.find((one) => one.author)?.author ?? null;
  const sights = [...seen].sort((a, b) => order(b.movedAt, a.movedAt) || order(b.seenAt, a.seenAt));
  const last = <K extends keyof PullSight>(key: K, of: readonly PullSight[] = sights): PullSight[K] | null => of.find((one) => one[key] !== null)?.[key] ?? null;
  const [movedAt, draft] = [last('movedAt'), last('draft')];
  // It lands once and for all. One that was only closed can open again.
  const state = sights.some((one) => one.state === 'merged') ? 'merged' : last('state');
  const over = isOver({ state });

  // Tests and conflicts belong to a commit. Only GitHub can tell one from a comment, once it was asked about the last move.
  // Until then those count that saw that move, so a comment on a pull request without tests says "not known" for the seconds
  // until GitHub has answered.
  const isAsked = told !== null && order(told.movedAt, movedAt) >= 0;
  const ofMove = sights.filter((one) => one.movedAt === movedAt);
  const ofCommit = isAsked ? sights.filter((one) => order(one.movedAt, told.commitBy) >= 0) : ofMove;
  // A T3 whose login may not see tests says "none" as well, so that counts only when no other look at the same commit saw tests.
  let checks = ofCommit.find((one) => one.checks !== null && one.checks !== 'none')?.checks ?? last('checks', ofCommit);
  const startedBy = Date.parse((isAsked ? told.commitBy : movedAt) ?? '') + TESTS_START_MS;
  // T3 moves `syncedAt` only when something changed, so a connected machine that still follows the pull request counts as of now.
  const lookedAt = (one: PullSight) => (live.has(one) ? Math.max(Date.parse(one.seenAt), now) : Date.parse(one.seenAt));
  const isTooSoon = checks === 'none' && !over && !ofCommit.some((one) => one.checks === 'none' && lookedAt(one) >= startedBy);
  if (isTooSoon) checks = null;

  let decision = last('decision');
  // T3 goes by the last thing that each reviewer said, so a comment hides an opinion from it.
  if (decision === 'none') {
    const opinion = last('decision', sights.filter((one) => one === told || one === board));
    if (opinion === 'approved' || opinion === 'changes') decision = opinion;
  }
  // GitHub goes on to say "changes requested" after all who wanted them were asked again. Then it waits for these. A later
  // move is a comment most of the time, and can be another such review: that is known once GitHub was asked about it.
  const critics = told?.reviews.filter(({ said }) => said === 'changes') ?? [];
  const answerBy = isAsked ? Infinity : Date.parse(ofMove.at(-1)!.seenAt) + ANSWER_MS;
  const isAskedAgain = decision === 'changes' && critics.length > 0 && now < answerBy && critics.every(({ login }) => told!.asked.some((one) => one.login === login));
  if (isAskedAgain) decision = 'required';

  let asked = told && (over ? [] : told.asked);
  if (told && !asked?.length && !over && !draft && decision !== 'approved' && decision !== 'changes') {
    const byRule = reviewerOf(repository, author);
    if (byRule && !told.reviews.some((one) => one.said !== 'commented' && isNamed(one, byRule))) asked = [{ ...byRule, kind: 'person', since: told.readyAt ?? told.openedAt }];
  }
  const waitsFor = isTooSoon && Number.isFinite(startedBy) ? startedBy : Infinity;
  const maySettleByTime = isTooSoon && Number.isFinite(startedBy) && ofCommit.some((one) => one.checks === 'none' && live.has(one));
  return {
    known: {
      id, movedTo: idAtGitHub === id ? null : idAtGitHub, url, repository, number, title: last('title'), branch: last('branch'), state, draft, author, checks,
      conflict: over ? null : last('conflict', ofCommit), decision, movedAt,
      mergedAt: state === 'merged' ? last('mergedAt') : null, closedAt: over ? last('closedAt') : null,
      asked, reviews: told && told.reviews, rounds: told && told.rounds, openedAt: told && told.openedAt, readyAt: told && told.readyAt,
    },
    until: Math.min(maySettleByTime ? startedBy : Infinity, isAskedAgain ? answerBy : Infinity),
    lookAt: waitsFor,
  };
}
