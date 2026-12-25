import type { DashboardSnapshot, InboxCard, T3Project, ThreadMessageItem, TrackerItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';

// A list of due tasks as the server sends it: before anybody asked for something, and with an agent on it.

export const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
export const ORDER = 'Close the first one and move the rest to today.';

export const task = (n: number, more: Partial<TrackerItem> = {}): TrackerItem => ({
  id: `linear:${n}`, source: 'linear', workspace: 'shop', issueKey: `NOR-${n}`, title: `Issue ${n}`, stateName: 'Todo', stateGroup: 'unstarted',
  priority: 'normal', assigneeName: 'Dana Reyes', ownerBucket: 'me', dueDate: '2026-11-30', isOverdue: true, isDueToday: false,
  url: `https://linear.app/northwind/issue/NOR-${n}`, projectName: null, updatedAt: at(0), readOnly: true, ...more,
});

/** Two due tasks, which an agent on Laptop takes in the project "Shop". */
export const dueCard = (more: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-due', fingerprint: 'fp-due', kind: 'tracker_triage', source: 'tracker', workspace: 'shop', priority: 'normal', basePriority: 'normal', score: 55,
  status: 'open', title: '2 tracker items due', summary: 'NOR-1 and NOR-2 are due', body: 'NOR-1 and NOR-2 are due', dueAt: null, askMessageId: null,
  items: [], threadId: null, threadTitle: null, threadLink: null, sourceRef: 'tracker:shop', sender: 'Linear', channel: 'Linear', buriedTurns: 0,
  askCreatedAt: at(0), updatedAt: at(0), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  metadata: { trackerItemIds: ['linear:1', 'linear:2'] }, start: { environmentId: 'laptop', projectId: 'p-shop' }, ...more,
}) as unknown as InboxCard;

/** The same card once an agent on Laptop has it. */
export const cardAtWork = (request: Partial<NonNullable<InboxCard['request']>> = {}, more: Partial<InboxCard> = {}): InboxCard => dueCard({
  threadId: 'thread-1', threadTitle: ORDER, threadLink: 't3-thread://v2/laptop/thread-1', start: undefined,
  request: { words: ORDER, askedAt: at(5), press: 'press-1', messageId: 'message-1', machine: 'Laptop', project: 'Shop', state: 'working', ...request },
  ...more,
} as Partial<InboxCard>);

/** What that agent asks, as a card of its own that stands in the other one. */
export const ownAsk = (more: Partial<InboxCard> = {}): InboxCard => dueCard({
  id: 'card-ask', kind: 'decision', title: 'Which one is the first?', summary: 'Which one is the first?', source: 't3',
  body: 'NEEDS YOU\nNeeds operator: Which one is the first?\nDefault: NOR-1', askMessageId: 'message-ask', askCreatedAt: at(9),
  items: [{ ask: 'Which one is the first?', defaultAction: 'NOR-1', hasDefault: true, reversible: true, deadlinePkt: null }],
  threadId: 'thread-1', threadTitle: ORDER, threadLink: 't3-thread://v2/laptop/thread-1', sender: ORDER, channel: 'T3 Thread', metadata: {}, start: undefined, ...more,
} as unknown as Partial<InboxCard>);

/** Somebody's message at a tool, which the person answers in Comms. */
export const messageCard = (more: Partial<InboxCard> = {}): InboxCard => dueCard({
  id: 'card-message', kind: 'linked_item', title: 'Dana Reyes: Can we meet on Thursday?', summary: 'Can we meet on Thursday?', body: 'Can we meet on Thursday?',
  sender: 'Dana Reyes', channel: 'Slack', metadata: { commsId: 'slack:1' }, start: undefined, ...more,
});

export const project = (id: string, title: string, environmentId: string, more: Partial<T3Project> = {}): T3Project => ({
  id, title, workspace: 'shop', environmentId, defaultProvider: 'claude', defaultModel: 'opus', defaultOptions: { effort: 'high' }, ...more,
}) as T3Project;

/** Laptop has two projects, Studio one of the same name. */
export const snapshotOf = (cards: InboxCard[], more: Partial<DashboardSnapshot> = {}): DashboardSnapshot => ({
  syncedAt: at(30), workspaces: [{ id: 'shop', label: 'Shop' }], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' },
  cards, workstreams: [], comms: [], health: [], subscriptions: [], trackers: [task(1), task(2)], rules: [], recentAudit: [], t3: t3State(),
  projects: [project('p-shop', 'Shop', 'laptop'), project('p-site', 'Website', 'laptop'), project('p-far', 'Shop', 'studio')], ...more,
}) as unknown as DashboardSnapshot;

export const said = (id: string, minute: number, text: string, role: 'user' | 'assistant' = 'assistant'): ThreadMessageItem =>
  ({ id, runId: 'run-1', role, createdBy: role === 'user' ? 'user' : 'agent', text, createdAt: at(minute) }) as ThreadMessageItem;

/** What the agent got after the person's words. */
export const ALONG = 'The words above the line are the order. A person gave it in Dusk, on a card of tasks that are due in Linear.\n\n```json\n[\n  {"key":"NOR-1"}\n]\n```';
export const FIRST = `${ORDER}\n\n---\n\n${ALONG}`;
