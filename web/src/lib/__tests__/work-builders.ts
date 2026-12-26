import { NO_BUILDS, pullBuild } from '@dusk/shared';
import type {
  WorkMatter, WorkMessage, WorkstreamWait, DashboardSnapshot, FinishedWork, FoundPullRequest, FoundTask, FoundWorkstream, FoundWorkstreamDetail, InboxCard, ReviewPill, WorkAgent, WorkBuild, WorkGroup, WorkHold, WorkModule,
  WorkPlace, WorkReview, WorkstreamNeed, WorkstreamsAnswer, WorkstreamStanding,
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
/** What a workstream or a group needs the person for next. */
export const need = (what: string, more: Partial<WorkstreamNeed> = {}): WorkstreamNeed => ({ what, now: false, day: null, at: null, is: 'by', card: null, about: null, url: null, ...more });
const told = (standing: WorkstreamStanding): Pick<FoundWorkstream, 'standing' | 'apart' | 'nextNeeded' | 'thenNeeded'> =>
  (standing === 'needs_you' ? { standing, apart: 'moving', nextNeeded: need('Answer it', { now: true }), thenNeeded: [] } : { standing, apart: standing, nextNeeded: null, thenNeeded: [] });
/** The same one, once it stands like that. */
export const stands = (one: FoundWorkstream, standing: WorkstreamStanding): FoundWorkstream => ({ ...one, ...told(standing) });
/** One that needs the person needs them now, unless `nextNeeded` says something else. */
export const row = (id: string, groupId: string, { standing = 'moving', ...more }: Partial<FoundWorkstream> = {}): FoundWorkstream => ({
  id, groupId, name: id, namedBy: 'plan', about: null, context: null, backSince: null, pinned: false, ...told(standing), status: 'It goes on.', next: null,
  waitsOn: [], asks: 0, askCards: [], finished: [], counts: { threads: 1, tasks: 0, pullRequests: 0 }, progress: null, stages: NO_BUILDS, places: [place(`${id}-place`, `northwind/${id}`)], movedAt: ago(1), ...more,
});
export const detailOf = (of: FoundWorkstream, more: Partial<FoundWorkstreamDetail> = {}): FoundWorkstreamDetail => ({
  ...of, finished: [], finishedBefore: [], waits: [], tasks: [], pullRequests: [], modules: [], builds: [], older: null, ...more,
});
export const group = (id: string, name = id, more: Partial<WorkGroup> = {}): WorkGroup => ({ id, name, hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, askCards: [], nextNeeded: null, thenNeeded: [], ...more });
export const answer = (groups: WorkGroup[], workstreams: FoundWorkstream[], more: Partial<WorkstreamsAnswer> = {}): WorkstreamsAnswer => ({
  groups, workstreams, dismissed: [], unsorted: 0,
  finding: { state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null, foundAt: ago(1), unread: false, missing: [] },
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
/** Something that an agent finished for the person. */
export const piece = (id: string, what: string, more: Partial<FinishedWork> = {}): FinishedWork => ({
  id, threadId: `thread-${id}`, thread: `Thread ${id}`, link: `t3-thread://v2/local/thread-${id}`, machine: 'Studio', what, look: null, url: null, at: ago(1), by: 'plan', ...more,
});

/** A question of an agent that waits on the person. */
export const question = (id: string, words: string, more: Partial<InboxCard> = {}): InboxCard => ({
  id, fingerprint: id, kind: 'decision', workspace: 'north', groupId: 'north', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
  title: `${id}: ${words}`, summary: words, body: words, recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: `ask-${id}`, reversibleDefault: false,
  items: [{ ask: words, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }], threadId: `thread-${id}`, threadTitle: `Thread ${id}`, threadLink: null, sourceRef: `t3:${id}`,
  sender: null, channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: ago(1), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, updatedAt: ago(1), ...more,
});
export const snapshotOf = (cards: readonly InboxCard[]) => ({
  syncedAt: ago(0), workspaces: [], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' }, cards, workstreams: [], projects: [], comms: [], health: [], subscriptions: [],
  trackers: [], rules: [], recentAudit: [],
}) as unknown as DashboardSnapshot;
/** What a card in the panel takes from the app. */
export const fromApp = (cards: readonly InboxCard[]) => ({ snapshot: snapshotOf(cards), onSnapshot() {}, onOpenHealth() {}, keysEnabled: true });

export const wait = (on: string, about: string | null, more: Partial<WorkstreamWait> = {}): WorkstreamWait => ({
  on, kind: 'review', text: 'Checkout in one step', ref: '#214', since: ago(48), url: null, about, ...more,
});
export const matter = (about: string, title: string, more: Partial<WorkMatter> = {}): WorkMatter => ({
  abouts: [about], title, ref: '#214', url: `https://example.com/${about}`, waits: [], ...more,
});
export const message = (id: string, about: string, text: string, more: Partial<WorkMessage> = {}): WorkMessage => ({
  id, about, channel: 'Slack', direction: 'in', person: 'Theo', text, at: ago(3), conversation: 'talk-theo', url: null, link: 'certain', why: 'Names #214 in northwind/shop-web', ...more,
});
