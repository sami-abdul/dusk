import { NO_BUILDS, pullBuild } from '@dusk/shared';
import type {
  FoundPullRequest, FoundTask, FoundWorkstream, FoundWorkstreamDetail, ReviewPill, WorkAgent, WorkBuild, WorkGroup, WorkHold, WorkModule, WorkPlace, WorkReview, WorkstreamsAnswer,
} from '@/lib/types';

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
  waitsOn: [], asks: 0, askCards: [], counts: { threads: 1, tasks: 0, pullRequests: 0 }, progress: null, stages: NO_BUILDS, places: [place(`${id}-place`, `northwind/${id}`)], movedAt: ago(1), ...more,
});
export const detailOf = (of: FoundWorkstream, more: Partial<FoundWorkstreamDetail> = {}): FoundWorkstreamDetail => ({
  ...of, waits: [], tasks: [], pullRequests: [], modules: [], builds: [], older: null, ...more,
});
export const group = (id: string, name = id, more: Partial<WorkGroup> = {}): WorkGroup => ({ id, name, hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, ...more });
export const answer = (groups: WorkGroup[], workstreams: FoundWorkstream[], more: Partial<WorkstreamsAnswer> = {}): WorkstreamsAnswer => ({
  groups, workstreams, dismissed: [], unsorted: 0,
  finding: { state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null, foundAt: ago(1), missing: [] },
  tools: { configured: ['github', 'linear'], syncedAt: ago(0.05), unavailable: [] }, ...more,
});

// ---- What is built in one ----

const MONDAY = ago(66);
export const hold = (kind: WorkHold['kind'], on: string | null = null, more: Partial<WorkHold> = {}): WorkHold => ({ kind, on, since: MONDAY, url: null, card: null, ...more });
export const review = (by: string, said: WorkReview['said'], more: Partial<WorkReview> = {}): WorkReview => ({ by, agent: false, said, at: MONDAY, url: null, rounds: null, ...more });
export const agent = (title: string, more: Partial<WorkAgent> = {}): WorkAgent => ({
  ref: `studio:${title}`, title, link: `t3-thread://v2/studio/${title}`, machine: 'Studio Mac', model: 'Opus 5.6', running: false, ranAt: MONDAY, ...more,
});
export const build = (number: number, stage: WorkBuild['stage'], more: Partial<WorkBuild> = {}, repository = 'northwind/shop-web'): WorkBuild => {
  const url = `https://example.com/${repository}/pull/${number}`;
  return {
    id: pullBuild(url), title: `Change ${number}`, stage, holds: [], pull: { repository, number, url, draft: false, author: null }, checks: null, reviews: [], reviewers: [],
    agents: [], task: null, taskId: null, taskBy: null, module: null, startedAt: null, movedAt: MONDAY, landedAt: stage === 'landed' ? MONDAY : null, ...more,
  };
};
export const module = (id: string, all: number, done: number, more: Partial<WorkModule> = {}): WorkModule => ({
  id, kind: 'milestone', name: id, ref: null, url: null, progress: { all, done, review: 0, moving: 0 }, stages: NO_BUILDS, ...more,
});
