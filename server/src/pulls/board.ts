import type { GitHubPr } from '../workstreams/github.js';
import { checksOf, decisionOf, OPINIONS, personOf } from './github.js';
import type { PullSight } from './types.js';
import { lineOf, momentOf, webUrl } from './words.js';

/** How an open one stood when the board read it. Null for an address that may not open from here. */
export function boardSight({ repository, number, ...pr }: GitHubPr, now: string): PullSight | null {
  const url = webUrl(pr.url);
  const said = (pr.reviews ?? []).flatMap(({ state }) => OPINIONS[state] ?? []);
  return url === null ? null : {
    url, repository, number, state: 'open', title: lineOf(pr.title), branch: pr.headRefName ?? null, draft: pr.isDraft ?? null, author: pr.author ? personOf(pr.author) : null,
    checks: checksOf(pr.statusCheckRollup && (pr.statusCheckRollup[0] ?? null)), decision: decisionOf(pr.reviewDecision, said),
    // GitHub names a conflict before anything else that is in the way. What it has not worked out yet, it calls unknown.
    conflict: !pr.mergeStateStatus || pr.mergeStateStatus === 'UNKNOWN' ? null : pr.mergeStateStatus === 'DIRTY',
    movedAt: momentOf(pr.updatedAt), mergedAt: null, closedAt: null, seenAt: pr.readAt ?? now,
  };
}
