import type { PullAnswer } from './github.js';
import type { KnownPull, PullPerson, PullSight } from './types.js';

/** All that was seen of one pull request. */
export interface Sights {
  /** What the T3 of each machine saw that has it on a thread. */
  t3: Iterable<PullSight>;
  /** From the list of open ones that the board reads. */
  board: PullSight | null;
  /** What GitHub itself said when it was asked about this one. */
  told: PullAnswer | null;
}

/** GitHub starts the tests of a new commit a moment after it, and until then there are none. */
export const TESTS_START_MS = 5 * 60_000;

/** Whether nothing more is to come. */
export const isOver = ({ state }: Pick<PullSight, 'state'>) => state === 'merged' || state === 'closed';
const order = (a: string | null, b: string | null) => ((a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0);
const isNamed = (one: { login: string | null; name: string | null }, by: { login: string | null; name: string | null }) =>
  [one.login, one.name].some((name) => name && [by.login, by.name].some((other) => other?.toLowerCase() === name.toLowerCase()));

/**
 * One answer out of all that was seen. What saw the later change counts more, and then what was seen later. `before` is the
 * answer until now, and `reviewerOf` says who reviews a repository by the settings file. `until` is when time alone makes
 * another answer of the same sights.
 */
export function putTogether(
  id: string, { t3, board, told }: Sights, before: KnownPull | null,
  reviewerOf: (repository: string, author: PullPerson | null) => { login: string | null; name: string } | null, now: number,
): { known: KnownPull; until: number } | null {
  const seen = [told, board, ...t3].filter((one) => one !== null);
  // These never change. Each source writes them in its own way, and so they are always from the same one.
  const { url, repository, number } = seen[0] ?? {};
  if (!url || !repository || !number) return null;
  const author = seen.find((one) => one.author)?.author ?? null;
  const sights = [...seen].sort((a, b) => order(b.movedAt, a.movedAt) || order(b.seenAt, a.seenAt));
  const last = <K extends keyof PullSight>(key: K): PullSight[K] | null => sights.find((one) => one[key] !== null)?.[key] ?? null;
  const [movedAt, draft] = [last('movedAt'), last('draft')];
  // It lands once and for all. One that was only closed can open again.
  const state = sights.some((one) => one.state === 'merged') ? 'merged' : last('state');
  const over = isOver({ state });

  let checks = last('checks');
  const startedBy = Date.parse(movedAt ?? '') + TESTS_START_MS;
  // One that had none until now has none after a comment either.
  const isTooSoon = checks === 'none' && !over && before?.checks !== 'none' && now < startedBy;
  if (isTooSoon) checks = null;

  // GitHub goes on to say "changes requested" after all who wanted them were asked again. Then it waits for these.
  const critics = told && order(told.movedAt, movedAt) >= 0 ? told.reviews.filter(({ said }) => said === 'changes') : [];
  const isAskedAgain = critics.length > 0 && critics.every(({ login }) => told!.asked.some((one) => one.login === login));
  const said = last('decision');
  const decision = said === 'changes' && isAskedAgain ? 'required' : said;

  let asked = told && (over ? [] : told.asked);
  if (told && !asked?.length && !over && !draft && decision !== 'approved' && decision !== 'changes') {
    const byRule = reviewerOf(repository, author);
    if (byRule && !told.reviews.some((one) => one.said !== 'commented' && isNamed(one, byRule))) asked = [{ ...byRule, kind: 'person', since: told.readyAt ?? told.openedAt }];
  }
  return {
    known: {
      id, url, repository, number, title: last('title'), branch: last('branch'), state, draft, author, checks, conflict: over ? null : last('conflict'), decision, movedAt,
      mergedAt: state === 'merged' ? last('mergedAt') : null, closedAt: over ? last('closedAt') : null,
      asked, reviews: told && told.reviews, rounds: told && told.rounds, openedAt: told && told.openedAt, readyAt: told && told.readyAt,
    },
    until: isTooSoon ? startedBy : Infinity,
  };
}
