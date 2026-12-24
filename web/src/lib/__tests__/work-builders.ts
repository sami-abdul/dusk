import { NO_BUILDS } from '@dusk/shared';
import type { FoundPullRequest, FoundTask, FoundWorkstream, FoundWorkstreamDetail, ReviewPill, WorkGroup, WorkPlace, WorkstreamsAnswer } from '@/lib/types';

/** Made-up workstreams for the tests of the Workstreams page. */

export const NOW = new Date(2026, 11, 24, 12, 0).getTime();
export const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

const LABELS: Partial<Record<ReviewPill['kind'], string>> = { review_by_you: 'PR open · Review by you', ready_to_merge: 'PR open · Ready to merge', open: 'PR open' };
export const pill = (kind: ReviewPill['kind'], label = LABELS[kind] ?? kind): ReviewPill => ({ kind, label });
export const waitsOn = (...people: string[]) => pill('blocked_on_reviewer', `PR open · Code review blocked on ${people.join(', ')}`);

export const pull = (number: number, title: string, pills: ReviewPill[] = [pill('open')], repository = 'northwind/shop-web'): FoundPullRequest => ({
  repository, number, title, url: `https://example.com/${repository}/pull/${number}`, reviewers: [], pills, movedAt: null,
});
export const task = (issueKey: string, title: string, more: Partial<FoundTask> = {}): FoundTask => ({
  id: issueKey.toLowerCase(), issueKey, title, url: `https://example.com/${issueKey}`, stateName: 'To do', stateGroup: 'unstarted', stateColor: null,
  priority: 'normal', assigneeName: null, labels: [], updatedAt: ago(5), dueDate: null, pullRequests: [], mine: false,
  module: null, parent: null, createdAt: null, startedAt: null, doneAt: null, ...more,
});
export const place = (id: string, name: string, more: Partial<WorkPlace> = {}): WorkPlace => ({
  id, kind: 'repository', name, url: `https://example.com/${id}`, part: null, shared: false, ...more,
});
export const row = (id: string, groupId: string, more: Partial<FoundWorkstream> = {}): FoundWorkstream => ({
  id, groupId, name: id, namedBy: 'plan', about: null, context: null, backSince: null, pinned: false, standing: 'moving', status: 'It goes on.', next: null,
  waitsOn: [], asks: 0, askCards: [], finished: [], counts: { threads: 1, tasks: 0, pullRequests: 0 }, progress: null, stages: NO_BUILDS, places: [place(`${id}-place`, `northwind/${id}`)], movedAt: ago(1), ...more,
});
export const detailOf = (of: FoundWorkstream, more: Partial<FoundWorkstreamDetail> = {}): FoundWorkstreamDetail => ({
  ...of, finished: [], finishedBefore: [], waits: [], tasks: [], pullRequests: [], modules: [], builds: [], older: null, ...more,
});
export const group = (id: string, name = id, more: Partial<WorkGroup> = {}): WorkGroup => ({ id, name, hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, ...more });
export const answer = (groups: WorkGroup[], workstreams: FoundWorkstream[], more: Partial<WorkstreamsAnswer> = {}): WorkstreamsAnswer => ({
  groups, workstreams, dismissed: [], unsorted: 0,
  finding: { state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null, foundAt: ago(1), missing: [] },
  tools: { configured: ['github', 'linear'], syncedAt: ago(0.05), unavailable: [] }, ...more,
});
