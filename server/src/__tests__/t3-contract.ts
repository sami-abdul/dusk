/*
 * What this app relies on in T3's own interface, as checks that run against any T3 server.
 *
 * `stand-in-t3.test.ts` runs them against the stand-in that the other tests talk to. Every night the
 * same ones run against real T3 servers. So the stand-in cannot be kinder than T3 is, and a new T3 that
 * behaves differently is found there first.
 *
 * Node runs this file as it is, so it imports no other file of the repository.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { z } from 'zod';

/* ---------- What T3 sends ---------- */

const text = z.string();
const id = z.string().min(1);
const moment = z.string().datetime();
const count = z.number().int().nonnegative();
const list = z.array(z.unknown());

const creator = z.enum(['user', 'agent', 'system']);
const source = z.enum(['web', 'mobile', 'mcp', 'provider', 'server']);
const approvalKind = z.enum(['command', 'file-read', 'file-change', 'mcp-elicitation', 'permission']);
const requestKind = z.enum([...approvalKind.options, 'dynamic_tool_call', 'user_input', 'auth_refresh']);
/** What a person can say to an approval, in T3's words. */
const approvalDecision = z.enum(['accept', 'acceptForSession', 'acceptAlways', 'decline', 'cancel']);
export const LIVE_STATES = ['preparing', 'queued', 'starting', 'running', 'waiting'] as const;
/** What a turn is once a person went back in the thread to before it. T3 deletes no message. */
export const UNDONE = 'rolled_back';
const RUN_STATES = [...LIVE_STATES, 'completed', 'interrupted', 'failed', 'cancelled', UNDONE] as const;

/** What T3 says about a thread wherever it names one. */
const thread = z.object({
  id, projectId: id, title: text, createdBy: creator, creationSource: source,
  providerInstanceId: id, modelSelection: z.object({ instanceId: id, model: id }),
  lineage: z.object({
    parentThreadId: id.nullable(), relationshipToParent: z.enum(['fork', 'subagent']).nullable(), rootThreadId: id,
  }),
  delegatedFrom: z.object({ environmentId: id, threadId: id, title: text }).optional(),
  /** Of a thread that a person moves to another machine. Once it has departed, it goes on over there, and this is its old copy. */
  handoff: z.object({ state: z.enum(['pending', 'departing', 'departed', 'failed']), environmentId: id, label: text }).optional(),
  createdAt: moment, updatedAt: moment, archivedAt: moment.nullable(), settledAt: moment.nullable(),
  snoozedUntil: moment.nullable(), deletedAt: moment.nullable(),
  /** The branch it works on, and its worktree when it has one of its own. */
  branch: id.nullable(), worktreePath: id.nullable(),
});
export const isSubagent = ({ lineage }: Json): boolean => lineage.relationshipToParent === 'subagent';

/** A thread in T3's list. */
export const listRow = thread.extend({
  status: z.enum(['idle', ...RUN_STATES]),
  latestRunId: id.nullable(), latestRunStartedAt: moment.nullable(), activeRunId: id.nullable(),
  pendingRuntimeRequest: z.object({
    id, kind: requestKind, createdAt: moment, blocking: z.boolean().optional(), userOnly: z.boolean().optional(),
  }).nullable(),
  /** Why its latest turn failed. When a limit of the plan stopped it, also when that ends, and what T3 does by itself then. */
  lastError: text.nullable(), usageLimitResetAt: moment.nullable(),
  limitRecovery: z.object({ runId: id, resetAt: moment, autoResume: z.boolean() }).nullable(),
  /** T3 never puts a message into its list, also not for a thread that is done. */
  latestVisibleMessage: z.null(),
  latestUserAuthoredMessageAt: moment.nullable(), itemCount: count,
}).refine((row) => row.activeRunId === null || (LIVE_STATES as readonly string[]).includes(row.status), 'names a turn that runs, and says it is over')
  .refine((row) => (row.status === 'idle') === (row.latestRunId === null), 'names its latest turn whenever there was one, and only then');

const project = z.object({ id, title: text, workspaceRoot: id, createdAt: moment, updatedAt: moment });
const shell = z.object({
  schemaVersion: z.literal(2), snapshotSequence: count, archivedThreads: z.array(z.never()), projects: z.array(project),
});
/** The list as T3 sends it once, when a client opens it. T3 before 0.1.18 does not name its log of events. */
export const wholeList = z.object({
  kind: z.literal('snapshot'), snapshot: shell.extend({ eventLogId: id.optional(), threads: z.array(listRow) }),
  resolvedRepositoryIdentityRoots: z.undefined(),
});
/** What T3 learned about the repositories behind some projects. It has the list's kind, and names those projects alone and no threads. */
export const repositoryDetails = z.object({
  kind: z.literal('snapshot'), snapshot: shell.extend({ threads: z.array(z.never()) }), resolvedRepositoryIdentityRoots: z.array(id),
}).refine(({ snapshot, resolvedRepositoryIdentityRoots: read }) => snapshot.projects.every((one) => read.includes(one.workspaceRoot)), 'names a project whose repository it did not read');
const listChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('thread.updated'), sequence: count, location: z.literal('active'), thread: listRow }),
  z.object({ kind: z.literal('thread.removed'), sequence: count, location: z.literal('active'), threadId: id }),
  z.object({ kind: z.literal('project.updated'), sequence: count, project }),
  z.object({ kind: z.literal('project.removed'), sequence: count, projectId: id }),
]);

/** Who sent a message that no person wrote: a thread, one of another machine, or a scheduled task. T3's own command names nobody. */
const sender = {
  senderThreadId: id.optional(), linkedSender: z.object({ environmentId: id, threadId: id, title: text }).optional(), scheduledTaskId: id.optional(),
};
export const threadMessage = z.object({
  id, threadId: id, runId: id.nullable(), role: z.enum(['user', 'assistant', 'system']), text, streaming: z.boolean(),
  attachments: list, createdBy: creator, creationSource: source, createdAt: moment, updatedAt: moment, ...sender,
});
/** A single step of a thread, here somebody's message to the agent. Null when there is no such step, or no such thread. */
export const messageStep = z.object({
  item: z.object({ id, type: z.literal('user_message'), messageId: id, text, createdBy: creator, creationSource: source, ...sender }).nullable(),
});
/**
 * The places of some words in a whole thread: how many there are, the entry that holds the one asked for, and the entries around it
 * with the number of their first place. An entry goes by the ID of its message.
 */
export const threadSearch = z.object({
  totalMatches: count, match: z.object({ entryId: id }).nullable(), navigation: z.array(z.object({ entryId: id, startIndex: count, count })).max(17),
});
/** Whether each message of the agent names its turn. It does everywhere but in the thread of a subagent. */
const namesTurns = (messages: { role: string; runId: string | null }[]) => messages.every((one) => one.role !== 'assistant' || one.runId !== null);
export const threadRun = z.object({
  id, threadId: id, ordinal: count, status: z.enum(RUN_STATES), userMessageId: id, rootNodeId: id.nullable(),
  requestedAt: moment, startedAt: moment.nullable(), completedAt: moment.nullable(),
});
/** Something that went wrong in a turn. That is why the turn failed when it names the turn itself, by the node at its root. */
export const threadFailure = z.object({
  id, threadId: id, runId: id.nullable(), nodeId: id.nullable(), type: z.literal('error'), status: z.literal('failed'),
  failure: z.object({ class: id, message: id, resetAt: moment.nullish() }),
});
/** What a person answered, by T3's ID of each question. */
const answers = z.record(id, z.union([text, z.array(text)]));
export const threadRequest = z.object({
  id, kind: requestKind, status: z.enum(['pending', 'resolved', 'expired', 'cancelled']), createdAt: moment, resolvedAt: moment.nullable(),
  /** Whether an answer still finds the agent that asked, or starts a new turn with a message, or does nothing at all. */
  responseCapability: z.discriminatedUnion('type', [
    /** An approval waits for one agent's session, and only some of these take a reason with a no. */
    z.object({ type: z.literal('live'), providerSessionId: id, supportsFeedback: z.boolean().optional() }),
    z.object({ type: z.literal('message') }), z.object({ type: z.literal('not_resumable'), reason: text }),
  ]),
  answers: answers.optional(), decision: approvalDecision.optional(), feedback: text.optional(),
});
/** The words of a question, which are an entry of the thread. Once a person answered, it holds that too. */
export const threadForm = z.object({
  id, threadId: id, type: z.literal('user_input_request'), requestId: id, status: id,
  questions: z.array(z.object({
    id, header: text, question: text, options: z.array(z.object({ label: text, description: text, value: text.optional(), preview: text.optional() })),
    multiSelect: z.boolean().optional(), minSelections: count.optional(), allowCustomAnswer: z.boolean().optional(),
    initialAnswer: text.optional(), required: z.boolean().optional(),
  })).min(1),
  questionAnswer: z.object({ requestId: id, answers }).optional(),
});
/**
 * A sign-in, a key or a password that an agent asks for on T3's own card, which is an entry of the thread and no
 * request. T3 says that a person saved it or declined, and what they typed to nobody.
 */
export const threadSecret = z.object({
  id, threadId: id, runId: id, type: z.literal('secret_request'), status: id, label: id, reason: id, url: id.optional(), placeholder: id.optional(),
  /** The agent gets a file with it. Without this, T3 uses it for the agent, who never sees it. */
  delivery: z.literal('file').optional(),
  fields: z.array(z.object({ name: id, label: id, placeholder: id.optional(), secret: z.boolean().optional(), optional: z.boolean().optional() })).min(1).optional(),
  secretStatus: z.enum(['pending', 'saved', 'declined', 'cancelled']),
});
const isForm = (one: Json): boolean => one?.type === 'user_input_request';
/**
 * What an agent asks leave for, which is an entry of the thread too. A card shows a person all that T3 says of it before
 * they allow it, so every field that T3 has is named here, and a new one is found.
 */
const others = z.unknown();
export const threadWish = z.object({
  id, threadId: id, type: z.literal('approval_request'), requestId: id, requestKind: approvalKind, status: id,
  title: text.nullable(), prompt: text.optional(), reason: text.optional(), appName: text.optional(),
  fullAccessOverride: z.enum(['ask_rule', 'provider_check']).optional(),
  pushHooks: z.object({ branch: text, files: z.array(text), commands: z.array(z.object({ name: text, command: text }).strict()) }).strict().optional(),
  options: z.array(z.object({ decision: approvalDecision, label: id, warning: id.optional(), scope: z.literal('project').optional() }).strict()).optional(),
  // What any entry has, about T3's own work with it.
  runId: others, nodeId: others, providerThreadId: others, providerTurnId: others, nativeItemRef: others, parentItemId: others, ordinal: others,
  startedAt: others, completedAt: others, updatedAt: others, deferredWork: others,
}).strict();
const isWish = (one: Json): boolean => one?.type === 'approval_request';
/** The entries of a thread in which an agent asks a person for something. */
const ASKS: Record<string, { shape: z.ZodTypeAny; what: string }> = {
  user_input_request: { shape: threadForm, what: 'the words of a question' }, secret_request: { shape: threadSecret, what: 'a sign-in' },
  approval_request: { shape: threadWish, what: 'the words of an approval' },
};
/** Where an agent works, by the session that an approval names. */
const agentSession = z.object({ id, cwd: id });
/**
 * Whether messages stand as T3 lists them: turn by turn, and in a turn by when each was begun. A message
 * that waited for its turn stands after the turn it waited for, though it was written before that was over.
 */
export function inTurns(messages: { runId: string | null; createdAt: string }[], runs: { id: string; ordinal: number }[]): boolean {
  const ordinals = new Map(runs.map((run) => [run.id, run.ordinal]));
  const turn = (one: { runId: string | null }) => ordinals.get(one.runId ?? '');
  const known = messages.filter((one) => turn(one) !== undefined);
  return known.every((one, i) => i === 0 || turn(known[i - 1])! < turn(one)!
    || (turn(known[i - 1]) === turn(one) && known[i - 1].createdAt <= one.createdAt));
}
/**
 * Whether a read lists its messages as T3 does. T3 looks only at a thread's newest items, such as messages and uses
 * of tools. What it adds from before those stands behind the rest, by when it was written.
 */
const asListed = ({ messages, runs }: { messages: { runId: string | null; createdAt: string }[]; runs: { id: string; ordinal: number }[] }) =>
  inTurns(messages, runs) || messages.some((one, at) => one.createdAt < messages[0].createdAt && inTurns(messages.slice(0, at), runs)
    && messages.slice(at + 1).every((next, i) => messages[at + i].createdAt <= next.createdAt));
const once = (all: { id: string }[]) => new Set(all.map((one) => one.id)).size === all.length;
/** Everything T3 can say about a thread. What a read did not ask for is there as an empty list. */
export const threadRead = z.object({
  thread, runtimeRequests: z.array(threadRequest),
  runs: z.array(threadRun).refine((all) => all.every((run, i) => i === 0 || all[i - 1].ordinal < run.ordinal), 'come in the order they were asked for'),
  messages: z.array(threadMessage).refine(once, 'come once each'),
  attempts: list, nodes: list, subagents: list, providerSessions: z.array(agentSession), providerThreads: list, providerTurns: list, plans: list,
  turnItems: list, checkpointScopes: list, checkpoints: list, contextHandoffs: list, contextTransfers: list, visibleTurnItems: list,
  updatedAt: moment,
}).refine(asListed, 'lists its messages turn by turn, and in a turn by when each was begun')
  .refine((read) => isSubagent(read.thread) || namesTurns(read.messages), 'names the turn its agent wrote each message in');
const threadSnapshot = z.object({
  kind: z.literal('snapshot'), snapshotSequence: count, projection: threadRead,
  historyCursor: id.nullable(), hasMoreHistory: z.boolean(), latestLocalTurnOrdinal: count.nullable(),
});
const isSaid = (one: { type: string }) => one.type === 'user_message' || one.type === 'assistant_message';
/** One thing in a thread as T3's parts of it list it: something that was said, or what an agent did between that. T3 numbers them. */
const threadThing = z.object({ item: z.object({
  toolName: text.nullish(), output: z.unknown().optional(),
  id, threadId: id, ordinal: count, type: id, status: id, runId: id.nullable(), messageId: id.nullish(), createdBy: creator.nullish(), text: text.nullish(),
  startedAt: moment.nullable(), completedAt: moment.nullable(), updatedAt: moment,
}).refine((one) => !isSaid(one) || (one.messageId && typeof one.text === 'string' && one.startedAt), 'says which message was said, its words and when') });
/** The newest part of a thread, and a part before it. Each names the place of the part before, or none at the beginning. */
export const newestPart = z.object({ projection: z.object({ visibleTurnItems: z.array(threadThing) }), historyCursor: id.nullable() });
export const partBefore = z.object({ items: z.array(threadThing), nextCursor: id.nullable() });
/** The events this app reads, and what they carry. */
const EVENTS: Record<string, z.ZodTypeAny> = {
  'message.updated': threadMessage, 'run.created': threadRun, 'run.updated': threadRun, 'runtime-request.updated': threadRequest,
};
/** The other events T3 has for a thread. */
const OTHER_EVENTS = new Set([
  'thread.created', 'thread.archived', 'thread.unarchived', 'thread.deleted', 'thread.settled', 'thread.unsettled', 'thread.snoozed',
  'thread.unsnoozed', 'thread.pinned', 'thread.unpinned', 'thread.visited', 'thread.visit-recorded', 'thread.marked-unread',
  'thread.metadata-updated', 'thread.runtime-mode-updated', 'thread.interaction-mode-updated', 'thread.model-selection-updated',
  'thread.provider-switched', 'run.background-work-cancelled', 'run.output-submitted', 'run-attempt.created', 'run-attempt.updated',
  'node.updated', 'subagent.updated', 'provider-session.attached', 'provider-session.updated', 'provider-session.detached',
  'provider-thread.updated', 'provider-turn.updated', 'turn-item.updated', 'plan.updated', 'checkpoint-scope.created',
  'checkpoint.captured', 'checkpoint.rollback-requested', 'context-handoff.updated', 'context-transfer.created', 'context-transfer.updated',
]);
/** Whether an event tells of something that went wrong. Of all else that an agent does this app reads only what it says. */
export const wentWrong = ({ type, payload }: Json) => type === 'turn-item.updated' && payload.type === 'error' && payload.status === 'failed';
const threadEvent = z.object({
  kind: z.literal('event'), sequence: count, event: z.object({ id, threadId: id, type: id, occurredAt: moment, payload: z.unknown() }),
});

export const descriptor = z.object({
  environmentId: id, label: id, platform: z.object({ os: id, arch: id, machine: id }), serverVersion: id,
  orchestrationProtocolVersion: z.literal(2),
  capabilities: z.object({ peerLinks: z.literal(true), linkClientPairing: z.literal(true) }),
});
export const provider = z.object({
  instanceId: id, driver: id, enabled: z.boolean(), status: z.enum(['ready', 'warning', 'error', 'disabled']),
  auth: z.object({ status: z.enum(['authenticated', 'unauthenticated', 'unknown']) }), checkedAt: moment,
  models: z.array(z.object({ slug: id, name: id, isCustom: z.boolean() })),
});
const plan = z.object({ instanceId: id, model: id, options: z.array(z.object({ id, value: z.union([text, z.boolean()]) })).optional() });
/** What a new thread starts with. A project can have a choice of its own for each of these. */
const startsWith = z.object({
  defaultModelSelection: plan.nullable(), fallbackModelSelection: plan.nullable(),
  defaultRuntimeMode: z.enum(['approval-required', 'auto-accept-edits', 'auto', 'full-access']),
  /** Left out until a person picks one. */
  defaultThreadEnvMode: z.enum(['local', 'worktree']).optional(), newWorktreesStartFromOrigin: z.boolean(),
});
export const settings = startsWith.extend({ projectSettingsOverrides: z.record(id, startsWith.partial()), projectSettingsFolded: z.boolean() });
/** What T3 answers when it is asked to look at its plans again. */
export const refreshed = z.object({ providers: z.array(provider) });
export const serverConfig = z.object({
  environment: descriptor, providers: z.array(provider), settings,
  directEndpoints: z.array(z.object({ kind: z.enum(['lan', 'tailnet']), httpBaseUrl: z.string().url() })),
});
/** What the stream of the settings sends: all of them at first, and later what changed. */
const settingsChange = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), config: serverConfig }),
  z.object({ type: z.literal('providerStatuses'), payload: z.object({ providers: z.array(provider) }) }),
  z.object({ type: z.literal('settingsUpdated'), payload: z.object({ settings }) }),
]);
/** A machine as `peerLinks.list` gives it. `peerLinks.names` gives its first two fields alone. */
export const linkedMachine = z.object({
  environmentId: id, label: id, urls: z.array(z.string().url()).min(1),
  access: z.enum(['read-only', 'approval-required', 'auto-accept-edits', 'auto', 'full-access']),
  status: z.enum(['reachable', 'unreachable', 'expired']), linkedAt: moment, expiresAt: moment,
  lastReachedAt: moment.nullable(), lastError: text.nullable(),
});
const linkTarget = { environmentId: id, label: id, urls: z.array(z.string().url()).min(1) };
/** What `peerLinks.pairClient` answers for a machine this T3 links to. */
export const linkedPairing = z.discriminatedUnion('type', [
  z.object({ type: z.literal('credential'), ...linkTarget, credential: id, expiresAt: moment }),
  z.object({ type: z.literal('unsupported'), ...linkTarget, reason: z.enum(['link_access', 'version', 'refused', 'unreachable']) }),
]);

type Json = any;

/** Reads a value as T3 sends it. When it is not, the error names the field. */
export function fits<S extends z.ZodTypeAny>(shape: S, value: unknown, what: string): z.output<S> {
  const read = shape.safeParse(value);
  if (read.success) return read.data;
  const [first] = read.error.issues;
  throw new assert.AssertionError({ message: `${what}: ${first.path.join('.') || 'it'}: ${first.message}` });
}

/** One value of the list's stream. */
export function listItem(value: Json) {
  if (value?.kind !== 'snapshot') return fits(listChange, value, 'a change of the list');
  return value.resolvedRepositoryIdentityRoots ? fits(repositoryDetails, value, 'repository details') : fits(wholeList, value, 'the list');
}

/** One value of a thread's stream. */
export function threadItem(value: Json) {
  if (value?.kind === 'snapshot') return fits(threadSnapshot, value, 'a watched thread');
  const { event } = fits(threadEvent, value, 'an event of a thread');
  if (EVENTS[event.type]) fits(EVENTS[event.type], event.payload, event.type);
  else if (wentWrong(event)) fits(threadFailure, event.payload, 'what went wrong in a turn');
  else assert.ok(OTHER_EVENTS.has(event.type), `T3 has no event ${event.type}`);
  const asks = event.type === 'turn-item.updated' && ASKS[(event.payload as Json).type];
  if (asks) fits(asks.shape, event.payload, asks.what);
  return value;
}

/** One value of the settings' stream. */
export const settingsItem = (value: Json) => fits(settingsChange, value, 'the settings');

/* ---------- A client that hides nothing ---------- */

/** What an agent does in a turn, one after the other. The agents of the rig in `scripts/t3-rig` take the same steps. */
export type AgentStep = { say: string } | { show: string } | { fail: string } | { ask: { question: string; options: string[]; then: AgentStep[] } }
  /** Asks leave to run a command, in a thread whose agent has to. What it does then goes by the answer. */
  | { approve: { command: string; then: AgentStep[]; otherwise: AgentStep[] } }
  /** Uses a tool. */
  | { command: string }
  /** Asks for a sign-in, a key or a password on T3's own card, and goes on once a person saved it or declined. */
  | { tool: 'request_secret'; input: { label: string; reason: string; url?: string; placeholder?: string; fields?: object[] } }
  /** Works for that many milliseconds. */
  | { wait: number };

/** A T3 server to check. */
export interface T3UnderTest {
  /** Where it answers, for example `http://127.0.0.1:3773`. */
  origin: string;
  /** Makes a pairing code for exactly these scopes, with the label `Contract`, as `t3 auth pairing create` does. */
  code(scopes: readonly string[]): Promise<string>;
  /**
   * A thread in the list that a person started and that is done, one like it whose agent asks before it runs a command,
   * one in the archive, and one that was deleted.
   */
  threads: { open: string; careful: string; archived: string; deleted: string };
  /** A machine this T3 links to with full access, or null when there is none. */
  linked: string | null;
  /** Writes down what the agent will do in the next turn of a thread. */
  script(threadId: string, steps: AgentStep[]): Promise<void>;
  /** Answers the question that a thread waits on, as a person does in T3. */
  answer(threadId: string, text: string): Promise<void>;
  /** Changes T3's settings, as a person does there. Null takes a choice back. */
  set(change: { defaultThreadEnvMode?: 'local' | 'worktree' | null; defaultRuntimeMode?: z.infer<typeof settings>['defaultRuntimeMode'] }): Promise<void>;
  /** Goes back in a thread to before its last turns, as a person does in T3 to write something else there. */
  goBack(threadId: string, turns: number): Promise<void>;
  /** Opens a thread whose agent has done its first turn, with T3's own command or as the agent of another thread does. Names it. */
  opens(by: 'command' | 'agent'): Promise<string>;
  /** Makes T3 read its repositories again, which it tells everybody who has the list open. */
  readRepositories(): Promise<void>;
  /** Adds what months of work leave behind: a done subagent of a settled thread, and 26 threads settled after that. Names the first of those. */
  oldWork(): Promise<{ settled: string; subagent: string }>;
}

const READ = 'orchestration:read';
const OPERATE = 'orchestration:operate';
export const SHELL = 'orchestration.subscribeShell';
export const WATCH = 'orchestration.subscribeThread';
export const THREAD = 'orchestration.getThreadProjection';
export const ENTRY = 'orchestration.getTurnItem';
export const SEARCH = 'orchestration.searchThread';
export const SECRET = 'secrets.answerRequest';
export const COMMAND = 'orchestration.dispatchCommand';
export const LAUNCH = 'orchestration.launchThread';
export const FOLDER = 'vcs.refreshStatus';
export const SETTINGS = 'subscribeServerConfig';
export const REFRESH = 'server.refreshProviders';
/** Who may use a T3, as its page lists them. This app does not ask for it: a person finds this app in it. */
export const CLIENTS = 'subscribeAuthAccess';
/** What this app asks T3 to leave out of its list. A T3 that does not know these leaves nothing out. */
export const SHORT_LIST = { omitIdleSubagents: true, omitOlderSettled: true };
/** The methods this app and these checks use, and the scope each needs. Another scope is not enough, and the refusal names this one. */
export const SCOPE_FOR: Record<string, string> = {
  'server.getConfig': READ, [SETTINGS]: READ, [REFRESH]: READ, [SHELL]: READ, [WATCH]: READ, [THREAD]: READ, [ENTRY]: READ, [SEARCH]: READ, 'peerLinks.names': READ,
  [FOLDER]: READ, [COMMAND]: OPERATE, [LAUNCH]: OPERATE, [SECRET]: OPERATE, 'peerLinks.list': 'access:read', [CLIENTS]: 'access:read', 'peerLinks.pairClient': 'access:write',
};
const GRANT = {
  grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
  requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
  subject_token_type: 'urn:t3:params:oauth:token-type:environment-bootstrap',
  client_label: 'Contract', client_device_type: 'desktop',
};

type Address = Pick<T3UnderTest, 'origin'>;
async function http(t3: Address, path: string, { token, form, json, method = form || json ? 'POST' : 'GET' }:
  { token?: string; form?: Record<string, string>; json?: object; method?: string } = {}) {
  const answer = await fetch(t3.origin + path, {
    method, body: form ? new URLSearchParams(form) : json && JSON.stringify(json), signal: AbortSignal.timeout(15_000),
    headers: {
      accept: 'application/json', 'x-t3-orchestration-protocol': '2',
      ...(json && { 'content-type': 'application/json' }), ...(token && { authorization: 'Bearer ' + token }),
    },
  });
  const body = await answer.text();
  let data: Json;
  try { data = JSON.parse(body); } catch { data = body; }
  return { status: answer.status, data };
}
const exchange = (t3: T3UnderTest, code: string, ...scopes: string[]) =>
  http(t3, '/oauth/token', { form: { ...GRANT, subject_token: code, scope: scopes.join(' ') } });

async function pair(t3: T3UnderTest, ...scopes: string[]): Promise<string> {
  const { status, data } = await exchange(t3, await t3.code(scopes), ...scopes);
  assert.equal(status, 200, `a good code is exchanged, not answered with ${status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data.access_token;
}
/** Sessions the checks share, one for each set of scopes, because each code takes T3's command a second. */
const shared = new WeakMap<T3UnderTest, Map<string, Promise<string>>>();
function session(t3: T3UnderTest, ...scopes: string[]) {
  if (!shared.has(t3)) shared.set(t3, new Map());
  const held = shared.get(t3)!;
  const key = scopes.join(' ');
  // One that failed is not kept, so the next check tries again and does not fail for the same moment.
  if (!held.has(key)) held.set(key, pair(t3, ...scopes).catch((error) => { held.delete(key); throw error; }));
  return held.get(key)!;
}

const ticketFor = (t3: Address, token?: string) => http(t3, '/api/auth/websocket-ticket/rpc', { token, method: 'POST' });

function socketUrl(t3: Address, ticket: string, protocol = '2') {
  const url = new URL('/ws', t3.origin.replace(/^http/, 'ws'));
  for (const [key, value] of Object.entries({ wsTicket: ticket, orchestrationProtocol: protocol, clientSurface: 'web' })) {
    if (value) url.searchParams.set(key, value);
  }
  return url;
}

/** Opens a socket. Resolves with it, or with T3's answer when T3 refuses it. */
function dial(url: URL): Promise<{ socket: WebSocket } | { status: number; data: Json }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { maxPayload: 64 * 1024 * 1024, handshakeTimeout: 15_000, perMessageDeflate: false });
    socket.once('open', () => resolve({ socket }));
    socket.once('error', reject);
    socket.once('unexpected-response', (_request, answer) => {
      let body = '';
      answer.on('data', (chunk) => { body += chunk; });
      answer.on('end', () => {
        let data: Json;
        try { data = JSON.parse(body); } catch { data = body; }
        resolve({ status: answer.statusCode ?? 0, data });
      });
    });
  });
}

type Exit = { _tag: 'Success'; value: Json } | { _tag: 'Failure'; cause: Json[] };

class Line {
  readonly frames: Json[] = [];
  closed = false;
  private seq = 0;
  private wake: () => void = () => undefined;
  private readonly socket: WebSocket;

  constructor(socket: WebSocket, acknowledges: boolean) {
    this.socket = socket;
    socket.on('message', (raw) => {
      const data = JSON.parse(raw.toString());
      for (const frame of Array.isArray(data) ? data : [data]) {
        this.frames.push(frame);
        if (frame._tag === 'Chunk' && acknowledges) this.acknowledge(frame.requestId);
      }
      this.wake();
    });
    socket.on('close', () => { this.closed = true; this.wake(); });
  }

  send(frame: object | string) { this.socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame)); }
  acknowledge(requestId: string) { this.send({ _tag: 'Ack', requestId }); }
  interrupt(requestId: string) { this.send({ _tag: 'Interrupt', requestId, interruptors: [] }); }
  close() { this.socket.terminate(); }

  request(tag: string, payload: object = {}) {
    const requestId = String(++this.seq);
    this.send({ _tag: 'Request', id: requestId, tag, payload, headers: [] });
    return requestId;
  }

  /** Waits until `look` finds something in what has arrived. */
  async until<T>(what: string, look: () => T | undefined | false, ms = 15_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const found = look();
      if (found) return found;
      if (this.closed) throw new assert.AssertionError({ message: `T3 closed the socket and had not sent ${what}` });
      if (Date.now() >= end) throw new assert.AssertionError({ message: `T3 did not send ${what} within ${ms / 1000} seconds` });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(500, end - Date.now()));
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  }

  exit(requestId: string): Promise<Exit> {
    return this.until('an answer', () => this.frames.find((one) => one._tag === 'Exit' && one.requestId === requestId)?.exit);
  }
  /** Everything a stream has sent so far. */
  values(requestId: string): Json[] {
    return this.frames.filter((one) => one._tag === 'Chunk' && one.requestId === requestId).flatMap((one) => one.values);
  }
  async value(tag: string, payload: object = {}): Promise<Json> {
    const exit = await this.exit(this.request(tag, payload));
    assert.equal(exit._tag, 'Success', `${tag} is answered: ${JSON.stringify(exit).slice(0, 300)}`);
    return (exit as Extract<Exit, { _tag: 'Success' }>).value;
  }
  /** The one reason T3 gives for a refusal. */
  async refusal(tag: string, payload: object = {}): Promise<Json> {
    const exit = await this.exit(this.request(tag, payload));
    assert.ok(exit._tag === 'Failure' && Array.isArray(exit.cause), `${tag} is refused with a list of causes: ${JSON.stringify(exit).slice(0, 300)}`);
    assert.equal(exit.cause.length, 1);
    return exit.cause[0];
  }
}

/** Runs `use` on a socket of its own and closes it. */
export async function onLine<T>(t3: Address, token: string, use: (line: Line) => Promise<T>, { acknowledges = true } = {}): Promise<T> {
  const dialled = await dial(socketUrl(t3, (await ticketFor(t3, token)).data.ticket));
  assert.ok('socket' in dialled, `the socket opens${'status' in dialled ? `, and is not refused with ${dialled.status}: ${JSON.stringify(dialled.data).slice(0, 300)}` : ''}`);
  const line = new Line(dialled.socket, acknowledges);
  try {
    return await use(line);
  } finally {
    line.close();
  }
}

const readOf = (threadId: string) => ({
  threadId, fields: ['messages', 'runtimeRequests', 'runs'], acceptPrunedOffWindowMessages: true, omitCheckpointFiles: true,
});
const message = (threadId: string, words: string, more: object = {}) => ({
  type: 'message.dispatch', commandId: randomUUID(), messageId: randomUUID(), threadId, text: words, attachments: [],
  createdBy: 'user', creationSource: 'web', dispatchMode: { type: 'start_immediately' }, ...more,
});
/** What starts a thread in the project of another one, on the same plan. */
const start = ({ projectId, modelSelection }: Json, words: string, workspaceStrategy: object = { type: 'root' }) => ({
  commandId: randomUUID(), threadId: randomUUID(), creationSource: 'web', projectId, title: words, generateTitle: true, modelSelection,
  runtimeMode: 'full-access', interactionMode: 'default', workspaceStrategy, initialMessage: { messageId: randomUUID(), text: words, attachments: [] },
});
const worktree = (baseRef: string, branch?: string) => ({ type: 'worktree', baseRef, ...(branch && { branch }), startFromOrigin: false });
/** What a request has to say, for T3 to look at who asks at all. */
const ASKED: Record<string, object> = {
  [REFRESH]: { instanceId: 'any' }, [WATCH]: { threadId: 'any' }, [THREAD]: { threadId: 'any' }, [ENTRY]: { threadId: 'any', itemId: 'any' },
  [SEARCH]: { threadId: 'any', query: 'any', index: 0 },
  [COMMAND]: message('any', 'Hello'), 'peerLinks.pairClient': { environmentId: 'any' },
  [SECRET]: { threadId: 'any', turnItemId: 'any', answer: { type: 'decline' } },
  [FOLDER]: { cwd: '/any', localOnly: true }, [LAUNCH]: start({ projectId: 'any', modelSelection: { instanceId: 'any', model: 'any' } }, 'Hello'),
};

/** What T3 says of a message as a step of its thread. */
const stepOf = async (line: Line, threadId: string, messageId: string) =>
  fits(messageStep, await line.value(ENTRY, { threadId, itemId: `turn-item:message:${encodeURIComponent(messageId)}` }), 'a step').item;

/** Waits until the turn that a message started is over, and says how it ended. The one before it can still have news then. */
const over = (line: Line, stream: string, messageId: string): Promise<Json> => line.until('the end of the turn', () => line.values(stream)
  .flatMap(({ projection, event }) => projection?.runs ?? (event.type.startsWith('run.') ? [event.payload] : []))
  .find((run) => run.userMessageId === messageId && !(LIVE_STATES as readonly string[]).includes(run.status)), 60_000);
/** What the list has said of a thread since it was opened, oldest first. */
const rowsOf = (line: Line, rows: string, threadId: string): Json[] =>
  line.values(rows).filter((one) => one.kind === 'thread.updated' && one.thread.id === threadId).map((one) => fits(listRow, one.thread, 'a thread in the list'));
/** Opens the list and one thread, and waits for what T3 has so far. */
async function follow(line: Line, threadId: string) {
  const [rows, stream] = [line.request(SHELL, SHORT_LIST), line.request(WATCH, { threadId, acceptBoundedSnapshot: true })];
  await line.until('the list and the thread so far', () => line.values(rows)[0] && line.values(stream)[0]);
  return { rows, stream };
}
const says = (...texts: string[]): AgentStep[] => texts.map((say) => ({ say }));
/** Lets the agent of the open thread ask for a colour with T3's form. Returns its words as T3 tells who follows the thread, and the message that began it. */
async function question(t3: T3UnderTest, line: Line, stream: string, then: AgentStep[]) {
  const { open } = t3.threads;
  const before = line.values(stream).length;
  await t3.script(open, [{ ask: { question: 'Which colour?', options: ['Blue', 'Green'], then } }]);
  const sent = message(open, 'Paint it, please.');
  await line.value(COMMAND, sent);
  const words = await line.until('the words of the question', () => line.values(stream).slice(before)
    .find(({ event }) => event?.type === 'turn-item.updated' && isForm(event.payload)), 60_000);
  return { form: fits(threadForm, words.event.payload, 'the words of a question'), sent };
}
/** Lets the agent that has to ask want to run a command. Returns its words, and the message that began it. */
async function wish(t3: T3UnderTest, line: Line, stream: string, command: string) {
  const { careful } = t3.threads;
  const before = line.values(stream).length;
  await t3.script(careful, [{ approve: { command, then: says('It ran.'), otherwise: says('I left it alone.') } }]);
  const sent = message(careful, 'Look at the shelf, please.');
  await line.value(COMMAND, sent);
  const words = await line.until('the words of the approval', () => line.values(stream).slice(before)
    .find(({ event }) => event?.type === 'turn-item.updated' && isWish(event.payload)), 60_000);
  return { asked: fits(threadWish, words.event.payload, 'the words of an approval'), sent };
}
/** More steps than T3 looks at when it is asked about a thread. */
const LONG_WORK: AgentStep[] = Array.from({ length: 80 }, (_, i) => ({ command: `ls shelf-${i}` }));

/* ---------- The checks ---------- */

export const contract: { name: string; check(t3: T3UnderTest): Promise<void> }[] = [
  {
    name: 'says who it is to anybody',
    async check(t3) {
      const { status, data } = await http(t3, '/.well-known/t3/environment');
      assert.equal(status, 200);
      fits(descriptor, data, 'the description');
    },
  },
  {
    name: 'takes a pairing code once',
    async check(t3) {
      const code = await t3.code([READ, OPERATE]);
      const first = await exchange(t3, code, READ, OPERATE);
      assert.equal(first.status, 200);
      assert.equal(first.data.token_type, 'Bearer');
      assert.equal(first.data.scope, `${READ} ${OPERATE}`);
      assert.ok(first.data.expires_in > 0);
      for (const used of [code, 'NOSUCHCODE22']) {
        const { status, data } = await exchange(t3, used, READ, OPERATE);
        assert.deepEqual([status, data.code, data.reason], [401, 'auth_invalid', 'invalid_credential']);
      }
    },
  },
  {
    name: 'gives a client what its code was made for, and not what it asks for beyond that',
    async check(t3) {
      const { status, data } = await exchange(t3, await t3.code([READ]), READ, OPERATE, 'access:read');
      assert.deepEqual([status, data.scope], [200, READ]);
      const known = await http(t3, '/api/auth/session', { token: data.access_token });
      assert.deepEqual([known.data.authenticated, known.data.scopes], [true, [READ]]);
      const none = await exchange(t3, await t3.code([READ]), 'access:write');
      assert.deepEqual([none.status, none.data.code, none.data.reason], [400, 'invalid_request', 'scope_not_granted']);
    },
  },
  {
    name: 'lists a client by the name of its code, and by what it says it runs on',
    async check(t3) {
      const own = `Check ${randomUUID()}`;
      const { data } = await http(t3, '/oauth/token', {
        form: { ...GRANT, client_label: own, client_os: own, subject_token: await t3.code([READ]), scope: READ },
      });
      const { sessionId } = (await http(t3, '/api/auth/session', { token: data.access_token })).data;
      await onLine(t3, await session(t3, READ, 'access:read'), async (line) => {
        const stream = line.request(CLIENTS);
        const { payload } = await line.until('the list of clients', () => line.values(stream)[0]);
        const { client } = payload.clientSessions.find((one: Json) => one.sessionId === sessionId);
        assert.deepEqual([client.label, client.os], ['Contract', own]);
      });
    },
  },
  {
    name: 'answers every question about a token with 200, and says there whether the token is good',
    async check(t3) {
      const good = await http(t3, '/api/auth/session', { token: await session(t3, READ, OPERATE) });
      assert.deepEqual([good.status, good.data.authenticated, good.data.scopes], [200, true, [READ, OPERATE]]);
      assert.ok(good.data.sessionId);
      for (const token of [undefined, 'not-a-token']) {
        const { status, data } = await http(t3, '/api/auth/session', { token });
        assert.deepEqual([status, data.authenticated, data.scopes], [200, false, undefined]);
      }
    },
  },
  {
    name: 'gives a socket ticket for a good token, which opens more than one socket',
    async check(t3) {
      const { status, data } = await ticketFor(t3, await session(t3, READ, OPERATE));
      assert.equal(status, 200);
      const left = Date.parse(data.expiresAt) - Date.now();
      assert.ok(left > 4 * 60_000 && left <= 6 * 60_000, `a ticket lasts five minutes, not ${Math.round(left / 1000)} seconds`);
      for (let i = 0; i < 2; i++) {
        const dialled = await dial(socketUrl(t3, data.ticket));
        assert.ok('socket' in dialled);
        dialled.socket.terminate();
      }
      for (const [token, reason] of [[undefined, 'missing_credential'], ['not-a-token', 'invalid_credential']]) {
        const refused = await ticketFor(t3, token);
        assert.deepEqual([refused.status, refused.data.code, refused.data.reason], [401, 'auth_invalid', reason]);
      }
    },
  },
  {
    name: 'opens no socket without a good ticket or for another protocol',
    async check(t3) {
      const wrong = await dial(socketUrl(t3, 'not-a-ticket'));
      assert.ok('status' in wrong);
      assert.deepEqual([wrong.status, wrong.data.code, wrong.data.reason], [401, 'auth_invalid', 'invalid_credential']);
      const { ticket } = (await ticketFor(t3, await session(t3, READ, OPERATE))).data;
      for (const protocol of ['1', '']) {
        const old = await dial(socketUrl(t3, ticket, protocol));
        assert.ok('status' in old);
        assert.deepEqual([old.status, old.data.code, old.data.orchestrationProtocolVersion], [426, 'orchestration_protocol_incompatible', 2]);
      }
    },
  },
  {
    name: 'ends a session, and its socket, for a client that may manage access',
    async check(t3) {
      const [mine, manager] = [await pair(t3, READ), await session(t3, READ, 'access:write')];
      const { sessionId } = (await http(t3, '/api/auth/session', { token: mine })).data;
      const { ticket } = (await ticketFor(t3, mine)).data;
      const end = (token: string) => http(t3, '/api/auth/clients/revoke', { token, json: { sessionId } });
      const refused = await end(mine);
      assert.deepEqual([refused.status, refused.data.code, refused.data.requiredScope], [403, 'insufficient_scope', 'access:write']);
      await onLine(t3, mine, async (line) => {
        await line.value('server.getConfig');
        assert.deepEqual(await end(manager), { status: 200, data: { revoked: true } });
        await line.until('the end of the socket', () => line.closed);
      });
      assert.equal((await http(t3, '/api/auth/session', { token: mine })).data.authenticated, false);
      assert.equal((await ticketFor(t3, mine)).status, 401);
      const late = await dial(socketUrl(t3, ticket));
      assert.ok('status' in late && late.status === 401, 'a ticket from before opens nothing');
    },
  },
  {
    name: 'answers a heartbeat',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      line.send({ _tag: 'Ping' });
      await line.until('Pong', () => line.frames.some((one) => one._tag === 'Pong'));
    }),
  },
  {
    name: 'keeps the socket open after something it does not understand',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      assert.deepEqual(await line.refusal('nothing.known'), { _tag: 'Die', defect: 'Unknown request tag: nothing.known' });
      for (const [payload, words] of [[{}, 'Missing key'], [{ threadId: 7 }, 'Expected string']] as const) {
        const { _tag, defect } = await line.refusal(THREAD, payload);
        assert.ok(_tag === 'Die' && defect.startsWith(words) && defect.includes('threadId'), defect);
      }
      line.send('nonsense');
      await line.until('a defect', () => line.frames.some((one) => one._tag === 'Defect'));
      await line.value('server.getConfig');
      assert.equal(line.closed, false);
    }),
  },
  {
    name: 'looks again at one plan when it is asked to, and answers with the list of all of them',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { providers } = fits(serverConfig, await line.value('server.getConfig'), 'the settings');
      const [{ instanceId }] = providers;
      const again = fits(refreshed, await line.value(REFRESH, { instanceId }), 'the plans');
      assert.deepEqual(again.providers.map((one) => one.instanceId), providers.map((one) => one.instanceId));
    }),
  },
  {
    name: 'refuses a method to a client without its scope, and names the scope',
    async check(t3) {
      const scopes = [...new Set(Object.values(SCOPE_FOR))];
      for (const scope of scopes) {
        await onLine(t3, await session(t3, ...scopes.filter((one) => one !== scope)), async (line) => {
          for (const [tag] of Object.entries(SCOPE_FOR).filter(([, needed]) => needed === scope)) {
            const { _tag, error } = await line.refusal(tag, ASKED[tag]);
            assert.deepEqual([tag, _tag, error._tag, error.requiredScope], [tag, 'Fail', 'EnvironmentAuthorizationError', scope]);
          }
        });
      }
    },
  },
  {
    name: 'sends the whole list once, and after that only what changed or what it learned about repositories',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const stream = line.request(SHELL, SHORT_LIST);
      const first = fits(wholeList, await line.until('the list', () => line.values(stream)[0]), 'the first list');
      const ids = first.snapshot.threads.map((one) => one.id);
      assert.deepEqual([t3.threads.open, t3.threads.archived, t3.threads.deleted].map((one) => ids.includes(one)), [true, false, false]);
      await t3.readRepositories();
      await line.until('repository details', () => line.values(stream).some((one) => one.resolvedRepositoryIdentityRoots), 30_000);
      for (const value of line.values(stream).slice(1)) {
        assert.ok(value.kind !== 'snapshot' || value.resolvedRepositoryIdentityRoots, 'the whole list comes once');
        listItem(value);
      }
    }),
  },
  {
    name: 'leaves out of its list only idle subagents and long settled threads, and tells of each once something happens there',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { settled, subagent } = await t3.oldWork();
      const [all, short] = [line.request(SHELL), line.request(SHELL, SHORT_LIST)];
      const lists = (stream: string) => line.values(stream).filter((one) => one.kind === 'snapshot' && !one.resolvedRepositoryIdentityRoots)
        .map((one) => fits(wholeList, one, 'a whole list').snapshot.threads);
      const [everything, listed] = await line.until('both lists', () => {
        const firsts = [lists(all)[0], lists(short)[0]];
        return firsts.every(Boolean) && firsts;
      });
      const has = (threads: { id: string }[], threadId: string) => threads.some((one) => one.id === threadId);
      const later = (than: string) => everything.filter((one) => one.settledAt && one.settledAt > than).length;
      for (const one of everything.filter(({ id }) => !has(listed, id))) {
        const idle = isSubagent(one) && !one.activeRunId && !one.pendingRuntimeRequest;
        assert.ok(idle || (one.settledAt && later(one.settledAt) >= 25), `"${one.title}" is left out, and it is neither`);
      }
      for (const threadId of [settled, subagent]) {
        await t3.script(threadId, says('That is in it now.'));
        await line.value(COMMAND, message(threadId, 'Put the new one in too, please.'));
        // A subagent whose parent was left out too comes with that one, in a whole list.
        await line.until('a thread that was left out', () => rowsOf(line, short, threadId).some((one) => one.settledAt === null)
          || lists(short).slice(1).some((one) => has(one, threadId)), 60_000);
      }
      for (const again of lists(short).slice(1)) {
        assert.ok(listed.every(({ id }) => has(again, id)), 'a list that comes later is whole too');
        const parents = again.filter(isSubagent).map(({ lineage }) => lineage.parentThreadId!);
        assert.ok(parents.every((parent) => has(again, parent)), 'and has the parent of every subagent in it');
      }
    }),
  },
  {
    name: 'reads a thread with the lists asked for, and the others empty',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const read = fits(threadRead, await line.value(THREAD, readOf(t3.threads.open)), 'a thread');
      assert.equal(read.thread.id, t3.threads.open);
      assert.ok(read.messages.length && read.runs.length);
      assert.ok(!('status' in (await line.value(THREAD, readOf(t3.threads.open))).thread), 'only the list says how a thread stands');
      const bare = fits(threadRead, await line.value(THREAD, { ...readOf(t3.threads.open), fields: ['runs'] }), 'a thread with its runs');
      assert.deepEqual([bare.messages.length, bare.runs.length], [0, read.runs.length]);
      const archived = fits(threadRead, await line.value(THREAD, readOf(t3.threads.archived)), 'an archived thread');
      assert.ok(archived.thread.archivedAt);
    }),
  },
  {
    name: 'neither reads nor watches a thread it does not have, and does not take a message for one that is closed',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      for (const threadId of [t3.threads.deleted, randomUUID()]) {
        for (const tag of [THREAD, WATCH]) {
          const { _tag, error } = await line.refusal(tag, tag === THREAD ? readOf(threadId) : { threadId, acceptBoundedSnapshot: true });
          assert.deepEqual([_tag, error._tag, error.threadId], ['Fail', 'OrchestrationV2GetThreadProjectionError', threadId]);
        }
      }
      for (const [threadId, words] of [[t3.threads.archived, 'is archived'], [t3.threads.deleted, 'is deleted'], [randomUUID(), 'No orchestration projection']]) {
        const { _tag, error } = await line.refusal(COMMAND, message(threadId, 'Hello'));
        assert.deepEqual([_tag, error._tag], ['Fail', 'OrchestrationV2DispatchCommandError']);
        assert.ok(error.message.includes(words), error.message);
      }
    }),
  },
  {
    name: 'takes no message above 120,000 characters',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { _tag, error } = await line.refusal(COMMAND, message(t3.threads.open, 'x'.repeat(120_001)));
      assert.deepEqual([_tag, error._tag], ['Fail', 'OrchestrationV2DispatchCommandError']);
      assert.ok(error.message.includes('120,000 characters'), error.message);
    }),
  },
  {
    name: 'tells a client that watches a thread everything so far, and then each step of a turn in its order',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows, stream } = await follow(line, open);
      const first = threadItem(line.values(stream)[0]);
      const before = await line.value(THREAD, readOf(open));
      assert.deepEqual(first.projection.messages.map((one: Json) => one.id), before.messages.map((one: Json) => one.id));

      // Give the list time to show the running turn before the agent finishes it.
      await t3.script(open, [{ say: 'Halfway there.' }, { wait: 1000 }, { say: 'All of it is done.' }]);
      const sent = message(open, 'Go on, please.');
      const { sequence } = await line.value(COMMAND, sent);
      assert.ok(Number.isInteger(sequence) && sequence > 0);
      const run = await over(line, stream, sent.messageId);
      await line.until('the end of the turn in the list', () => {
        const last = rowsOf(line, rows, open).at(-1);
        return last?.latestRunId === run.id && last.status === 'completed';
      });

      const steps = line.values(stream).slice(1);
      steps.forEach(threadItem);
      assert.ok(namesTurns(steps.flatMap(({ event }) => (event.type === 'message.updated' ? [event.payload] : []))), 'each message of the agent names its turn');
      const told = steps.flatMap(({ event: { type, payload } }) => (
        type === 'run.created' || type === 'run.updated' ? [payload.status]
          : type === 'message.updated' && !payload.streaming ? [`${payload.role}: ${payload.text}`] : []));
      const order = ['starting', 'user: Go on, please.', 'running', 'assistant: Halfway there.', 'assistant: All of it is done.', 'completed'];
      let at = -1;
      for (const step of order) {
        const next = told.indexOf(step, at + 1);
        assert.ok(next > at, `"${step}" comes in its turn: ${told.join(' | ')}`);
        at = next;
      }
      const states = rowsOf(line, rows, open);
      assert.ok(states.some((row) => row.activeRunId === run.id), 'the list shows the turn while it runs');
      assert.equal(states.at(-1)!.activeRunId, null);

      const after = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread after the turn');
      assert.equal(after.runs.length, before.runs.length + 1);
      assert.deepEqual(after.messages.slice(-3).map((one) => [one.role, one.createdBy, one.text]), [
        ['user', 'user', 'Go on, please.'], ['assistant', 'agent', 'Halfway there.'], ['assistant', 'agent', 'All of it is done.'],
      ]);
      assert.equal(after.messages.at(-3)!.id, sent.messageId);
      assert.equal(after.runs.at(-1)!.userMessageId, sent.messageId);
    }),
  },
  {
    name: 'keeps a message that comes during a turn until that is over, and lists it after that turn with the time it was written',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows, stream } = await follow(line, open);
      // Long enough that the next message is sent and read before the turn is over, on a busy computer too.
      await t3.script(open, [{ say: 'The big ones.' }, { wait: 3000 }, { say: 'And the small ones.' }]);
      await line.value(COMMAND, message(open, 'Which chairs are there?'));
      await line.until('the first answer', () => line.values(stream).some(({ event }) => event?.payload.text === 'The big ones.'), 60_000);
      await t3.script(open, says('Four.'));
      const sent = message(open, 'And how many?', { dispatchMode: { type: 'queue_after_active' } });
      await line.value(COMMAND, sent);
      const waiting = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread while a message waits');
      const [running, queued] = waiting.runs.slice(-2);
      assert.deepEqual([queued.status, queued.userMessageId, waiting.messages.at(-1)!.id], ['queued', sent.messageId, sent.messageId]);
      const row = await line.until('the message that waits in the list', () => rowsOf(line, rows, open).find((one) => one.status === 'queued' && one.activeRunId));
      assert.deepEqual([row.latestRunId, row.activeRunId], [queued.id, running.id], 'the list tells of the newest turn, and names the one that runs');
      assert.equal(await stepOf(line, open, sent.messageId), null, 'a message that waits is no step of its thread yet');
      await over(line, stream, sent.messageId);
      assert.equal((await stepOf(line, open, sent.messageId))?.messageId, sent.messageId);
      const { messages } = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread after both turns');
      assert.deepEqual(messages.slice(-5).map((one) => one.text), ['Which chairs are there?', 'The big ones.', 'And the small ones.', 'And how many?', 'Four.']);
      assert.ok(messages.at(-2)!.createdAt < messages.at(-3)!.createdAt, 'it keeps the time it was written');
    }),
  },
  {
    name: 'says of a turn that it failed and why, in the thread and in the list, and keeps what its agent wrote',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows, stream } = await follow(line, open);
      await t3.script(open, [{ say: 'Half of it is built.' }, { fail: 'The build stopped.' }]);
      const sent = message(open, 'Build it, please.');
      await line.value(COMMAND, sent);
      const run = await over(line, stream, sent.messageId);
      assert.equal(run.status, 'failed');
      const row = await line.until('the failed turn in the list', () => rowsOf(line, rows, open).find((one) => one.status === 'failed'));
      assert.deepEqual([row.latestRunId, row.activeRunId, row.latestRunStartedAt], [run.id, null, run.startedAt]);
      const told = line.values(stream).flatMap(({ event }) => event ?? []);
      const [why, end] = [told.findLastIndex(wentWrong), told.findIndex(({ type, payload }) => type === 'run.updated' && payload.status === 'failed')];
      assert.ok(why >= 0 && why < end, 'the thread says why before it says that the turn is over');
      const { runId, nodeId, failure } = fits(threadFailure, told[why].payload, 'why the turn failed');
      assert.deepEqual([runId, nodeId], [run.id, run.rootNodeId], 'it names the turn itself');
      assert.ok(failure.message.includes('The build stopped.'), failure.message);
      assert.equal(row.lastError, failure.message, 'the list says the same, with the end of the turn');
      const { messages, runs } = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread after that');
      assert.deepEqual([runs.at(-1)!.id, runs.at(-1)!.status], [run.id, 'failed']);
      const last = messages.at(-1)!;
      assert.deepEqual([last.runId, last.text, last.streaming], [run.id, 'Half of it is built.', false]);
      const again = line.request(WATCH, { threadId: open, acceptBoundedSnapshot: true });
      const { projection } = await line.until('the thread for who watches it after that', () => line.values(again)[0]);
      const lists = projection.turnItems.filter((payload: Json) => wentWrong({ type: 'turn-item.updated', payload }));
      assert.deepEqual(fits(threadFailure, lists.at(-1), 'why it failed, for who watches it after that'), fits(threadFailure, told[why].payload, 'why it failed'));
    }),
  },
  {
    name: 'says in the thread and in the list which question a turn waits on, until a person answers it',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows, stream } = await follow(line, open);
      await t3.script(open, [{ ask: { question: 'Which colour?', options: ['Blue', 'Green'], then: says('Blue it is.') } }]);
      const sent = message(open, 'Paint it, please.');
      await line.value(COMMAND, sent);
      const asking = await line.until('the question in the list', () => rowsOf(line, rows, open).find((one) => one.pendingRuntimeRequest), 60_000);
      assert.deepEqual([asking.status, asking.pendingRuntimeRequest.kind], ['running', 'user_input']);
      const { id: question } = asking.pendingRuntimeRequest;
      const asked = async () => fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread').runtimeRequests.find((one) => one.id === question);
      assert.equal((await asked())?.status, 'pending');
      await t3.answer(open, 'Blue');
      assert.equal((await over(line, stream, sent.messageId)).status, 'completed');
      const told = line.values(stream).flatMap(({ event }) => (event?.type === 'runtime-request.updated' && event.payload.id === question ? [event.payload.status] : []));
      assert.deepEqual([told[0], told.at(-1)], ['pending', 'resolved']);
      const answered = await asked();
      assert.ok(answered?.status === 'resolved' && answered.resolvedAt);
      await line.until('the end of the question in the list', () => rowsOf(line, rows, open).at(-1)?.pendingRuntimeRequest === null);
      const list = rowsOf(line, rows, open);
      const { latestUserAuthoredMessageAt } = list[list.findLastIndex((one) => one.pendingRuntimeRequest) + 1];
      assert.ok(latestUserAuthoredMessageAt! > asking.pendingRuntimeRequest.createdAt, 'the answer counts as something the person wrote, from the same moment on');
    }),
  },
  {
    name: 'tells the threads its own command opened from those an agent did by who sent the first message, and says when a person wrote there',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const [byCommand, byAgent] = [await t3.opens('command'), await t3.opens('agent')];
      const rows = line.request(SHELL, SHORT_LIST);
      const { snapshot } = fits(wholeList, await line.until('the list', () => line.values(rows)[0]), 'the list');
      const first = (threadId: string) => stepOf(line, threadId, threadId);
      for (const threadId of [byCommand, byAgent]) {
        const { createdBy, creationSource, latestUserAuthoredMessageAt } = snapshot.threads.find((one) => one.id === threadId)!;
        assert.deepEqual([/^mcp:[^:]+$/.test(threadId), createdBy, creationSource, latestUserAuthoredMessageAt], [true, 'agent', 'mcp', null], 'its row says the same of both');
        const { messageId, senderThreadId, linkedSender, scheduledTaskId } = (await first(threadId))!;
        assert.deepEqual([messageId, Boolean(senderThreadId), linkedSender, scheduledTaskId], [threadId, threadId === byAgent, undefined, undefined]);
      }
      assert.deepEqual([await first(t3.threads.open), await first(randomUUID())], [null, null], 'a thread of a person has no such message, and neither has one that is not there');

      await t3.script(byAgent, says('Those too.'));
      await line.value(COMMAND, message(byAgent, 'And the stools, please.'));
      await line.until('that a person wrote there', () => rowsOf(line, rows, byAgent).some((one) => one.latestUserAuthoredMessageAt));
    }),
  },
  {
    name: 'gives the words of a question that waits to everybody who follows its thread, and one by one to who asks for them',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { stream } = await follow(line, open);
      const { form, sent } = await question(t3, line, stream, says('Then it is blue.'));
      const [{ question: words, options }] = form.questions;
      assert.deepEqual([words, options.map(({ label }) => label), form.status], ['Which colour?', ['Blue', 'Green'], 'waiting']);
      const late = line.request(WATCH, { threadId: open, acceptBoundedSnapshot: true });
      const { projection } = threadItem(await line.until('the thread for somebody who follows it later', () => line.values(late)[0]));
      const forms = projection.turnItems.filter(isForm).filter((one: Json) => one.requestId === form.requestId);
      assert.deepEqual(forms.map((one: Json) => fits(threadForm, one, 'the words for somebody who comes later')), [form]);
      assert.deepEqual(fits(threadForm, (await line.value(ENTRY, { threadId: open, itemId: form.id })).item, 'the words alone'), form);
      assert.deepEqual(await line.value(ENTRY, { threadId: open, itemId: 'nothing' }), { item: null });
      await t3.answer(open, 'Blue');
      await over(line, stream, sent.messageId);
    }),
  },
  {
    name: 'gives all it knows of what an agent asks leave for, and where that agent works, and takes a yes or a no from a client once',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { careful } = t3.threads;
      const { rows, stream } = await follow(line, careful);
      const inThread = async (requestId: string) => {
        const read = fits(threadRead, await line.value(THREAD, { threadId: careful, fields: ['runtimeRequests', 'providerSessions'], omitCheckpointFiles: true }),
          'a thread with what its agent asks leave for');
        return { ...read.runtimeRequests.find((one) => one.id === requestId)!, sessions: read.providerSessions };
      };
      const refused = async (command: object, words: string) => {
        const { _tag, error } = await line.refusal(COMMAND, command);
        assert.deepEqual([_tag, error._tag], ['Fail', 'OrchestrationV2DispatchCommandError']);
        assert.ok(error.message.includes(words), error.message);
      };
      for (const { decision, status, then } of [
        { decision: 'decline', status: 'cancelled', then: 'I left it alone.' }, { decision: 'accept', status: 'completed', then: 'It ran.' },
      ] as const) {
        const { asked, sent } = await wish(t3, line, stream, `ls shelf-${decision}`);
        const { id: itemId, requestId } = asked;
        assert.deepEqual([asked.requestKind, asked.status], ['command', 'waiting']);
        assert.ok(asked.prompt?.includes(`ls shelf-${decision}`), 'the whole command is in its words');
        const offered = asked.options?.map((one) => one.decision) ?? approvalDecision.options;
        assert.ok(offered.includes('accept') && offered.includes('decline'));
        await line.until('the approval in the list', () => rowsOf(line, rows, careful).at(-1)?.pendingRuntimeRequest?.kind === 'command');
        const open = await inThread(requestId);
        assert.ok(open.status === 'pending' && open.kind === 'command' && open.responseCapability.type === 'live');
        const { providerSessionId } = open.responseCapability;
        assert.ok(open.sessions.some((one) => one.id === providerSessionId), 'the session it waits for says where the agent works');
        assert.deepEqual(fits(threadWish, (await line.value(ENTRY, { threadId: careful, itemId })).item, 'the words alone'), asked);

        const answer = (more: object = {}) => ({ type: 'runtime-request.respond', commandId: randomUUID(), threadId: careful, requestId, decision, ...more });
        await refused(answer({ requestId: 'nobody-asked' }), 'was not found');
        await refused(answer({ decision: 'accept', feedback: 'Fine.' }), 'Feedback requires a live approval that supports it and a decline decision.');
        assert.equal((await inThread(requestId)).status, 'pending', 'an answer that is refused leaves the approval open');

        const first = answer();
        const { sequence } = await line.value(COMMAND, first);
        const ended = await inThread(requestId);
        assert.deepEqual([ended.status, ended.decision], ['resolved', decision], 'it is over once T3 has taken the answer, a no as well as a yes');
        assert.ok(ended.resolvedAt);
        assert.deepEqual(await line.value(COMMAND, { ...first, decision: 'accept' }), { sequence }, 'a second one with that ID changes nothing');
        await refused(answer(), 'is resolved');
        assert.equal((await over(line, stream, sent.messageId)).status, 'completed');

        const { item } = await line.value(ENTRY, { threadId: careful, itemId });
        assert.equal(fits(threadWish, item, 'the words after the answer').status, status, 'its entry does not tell a no from a stop');
        const told = line.values(stream).slice(1).map((value) => threadItem(value).event);
        assert.equal(told.findLast(({ type, payload }) => type === 'runtime-request.updated' && payload.id === requestId).payload.decision, decision);
        assert.ok(told.some(({ type, payload }) => type === 'message.updated' && payload.text === then), 'the agent goes on with it');
      }
    }),
  },
  {
    name: 'takes the answers to a question that waits from a client once, and says from then on what they are',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { stream } = await follow(line, open);
      const { form: { id: itemId, requestId, questions: [{ id: asked }] }, sent } = await question(t3, line, stream, says('Green it is.'));
      const inThread = async () => fits(threadRead, await line.value(THREAD, { threadId: open, fields: ['runtimeRequests', 'runs'], omitCheckpointFiles: true }),
        'a thread with what it asks').runtimeRequests.find((one) => one.id === requestId)!;
      assert.deepEqual([(await inThread()).status, (await inThread()).responseCapability.type], ['pending', 'live']);

      const answer = (more: object = {}) => ({ type: 'runtime-request.respond', commandId: randomUUID(), threadId: open, requestId, answers: { [asked]: 'Green' }, ...more });
      const refused = async (command: object, words: string) => {
        const { _tag, error } = await line.refusal(COMMAND, command);
        assert.deepEqual([_tag, error._tag], ['Fail', 'OrchestrationV2DispatchCommandError']);
        assert.ok(error.message.includes(words), error.message);
      };
      await refused(answer({ requestId: 'nobody-asked' }), 'was not found');
      await refused(answer({ answers: { other: 'Green' } }), 'No question has the id "other"');
      assert.equal((await inThread()).status, 'pending', 'an answer that is refused leaves the question open');

      const first = answer();
      const { sequence } = await line.value(COMMAND, first);
      assert.ok(Number.isInteger(sequence) && sequence > 0);
      const ended = await inThread();
      assert.deepEqual([ended.status, ended.answers], ['resolved', { [asked]: 'Green' }], 'it is over once T3 has taken the answer');
      assert.deepEqual(await line.value(COMMAND, { ...first, answers: { [asked]: 'Blue' } }), { sequence }, 'a second one with that ID changes nothing');
      await refused(answer({ answers: { [asked]: 'Blue' } }), 'is resolved');
      assert.equal((await over(line, stream, sent.messageId)).status, 'completed');

      assert.deepEqual((await inThread()).answers, { [asked]: 'Green' });
      const { item } = await line.value(ENTRY, { threadId: open, itemId });
      assert.deepEqual([item.status, fits(threadForm, item, 'the words after the answer').questionAnswer], ['completed', { requestId, answers: { [asked]: 'Green' } }]);
      const steps = line.values(stream).slice(1).map((value) => threadItem(value).event);
      const told = (type: string) => steps.filter((one) => one.type === type).map((one) => one.payload);
      assert.deepEqual(told('runtime-request.updated').findLast((one) => one.id === requestId).answers, { [asked]: 'Green' });
      assert.deepEqual(told('turn-item.updated').findLast((one) => one.id === itemId).questionAnswer.answers, { [asked]: 'Green' });
      assert.ok(told('message.updated').some((one) => one.text === 'Green it is.'), 'the agent goes on with it');
      const { messages } = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread after the answer');
      assert.deepEqual(messages.filter((one) => one.id === `async-answer:${requestId}`).map((one) => [one.role, one.createdBy, one.text]),
        [['user', 'user', 'Which colour?\nGreen']], 'the answer is a message of the person too');
    }),
  },
  {
    name: 'names the entry of a sign-in that an agent waits for, takes what a person gives for it once, and tells nobody what that was',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows, stream } = await follow(line, open);
      const key = { label: 'Price list', reason: 'To see the prices.', placeholder: 'Paste the key' };
      const signIn = { label: 'Paint shop', reason: 'To order the paint.', url: 'https://paint.example.com/sign-in', fields: [
        { name: 'user', label: 'Email address', placeholder: 'dana@example.com', secret: false }, { name: 'password', label: 'Password' },
        { name: 'team', label: 'Team', optional: true }] };
      await t3.script(open, [{ tool: 'request_secret', input: key }, { tool: 'request_secret', input: signIn }, ...says('It is ordered.')]);
      const sent = message(open, 'Order the paint, please.');
      await line.value(COMMAND, sent);
      const listed = async (before?: string) => (await line.until('a sign-in in the list', () => rowsOf(line, rows, open)
        .find(({ pendingRuntimeRequest: one }) => one && one.id !== before), 60_000)).pendingRuntimeRequest;
      const entry = async (itemId: string) => fits(threadSecret, (await line.value(ENTRY, { threadId: open, itemId })).item, 'a sign-in');
      const states = (itemId: string) => line.values(stream).slice(1).map((value) => threadItem(value).event)
        .flatMap(({ type, payload }) => (type === 'turn-item.updated' && payload.id === itemId ? [payload.secretStatus] : []));
      const answer = (turnItemId: string, given: object) => ({ threadId: open, turnItemId, answer: given });
      const refused = async (payload: object, reason: string) => {
        const { _tag, error } = await line.refusal(SECRET, payload);
        assert.deepEqual([_tag, error._tag, error.reason, error.message], ['Fail', 'SecretRequestError', reason, undefined]);
      };

      const { id: first, ...named } = await listed();
      assert.deepEqual([named.kind, named.blocking, named.userOnly], ['user_input', true, true]);
      const { label, reason, placeholder, fields, status, secretStatus } = await entry(first);
      assert.deepEqual([{ label, reason, placeholder }, fields, status, secretStatus], [key, undefined, 'waiting', 'pending']);
      const { runtimeRequests } = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread');
      assert.ok(runtimeRequests.every((one) => one.id !== first && one.status !== 'pending'), 'it is no request');
      await refused(answer('nobody-asked', { type: 'decline' }), 'not_found');
      await refused(answer(first, { type: 'save', values: { key: 'Green' } }), 'fields_mismatch');
      assert.equal((await entry(first)).secretStatus, 'pending', 'an answer that is refused leaves it open');
      await line.value(SECRET, answer(first, { type: 'decline' }));
      const declined = await entry(first);
      assert.deepEqual([declined.status, declined.secretStatus], ['cancelled', 'declined'], 'it is over once T3 has taken the answer');

      const { id: second } = await listed(first);
      const asked = await entry(second);
      assert.deepEqual([asked.label, asked.reason, asked.url, asked.fields], [signIn.label, signIn.reason, signIn.url, signIn.fields]);
      const typed = `made-up-${randomUUID()}`;
      await refused(answer(second, { type: 'save', secret: typed }), 'fields_mismatch');
      await refused(answer(second, { type: 'save', values: { user: 'dana@example.com' } }), 'fields_mismatch');
      await refused(answer(second, { type: 'save', values: { user: 'dana@example.com', password: typed, size: 'L' } }), 'fields_mismatch');
      await line.value(SECRET, answer(second, { type: 'save', values: { user: 'dana@example.com', password: typed } }));
      const saved = await entry(second);
      assert.deepEqual([saved.status, saved.secretStatus], ['completed', 'saved']);
      await refused(answer(second, { type: 'decline' }), 'already_answered');
      await refused(answer(first, { type: 'save', secret: typed }), 'already_answered');

      assert.equal((await over(line, stream, sent.messageId)).status, 'completed');
      assert.deepEqual([first, second].map((one) => [states(one)[0], states(one).at(-1)]), [['pending', 'declined'], ['pending', 'saved']]);
      await line.until('the end of the sign-in in the list', () => rowsOf(line, rows, open).at(-1)?.pendingRuntimeRequest === null);
      const whole = await line.value(THREAD, { threadId: open });
      assert.equal(whole.messages.at(-1).text, 'It is ordered.', 'the agent goes on with it');
      assert.ok(!JSON.stringify(line.frames).includes(typed), 'what was typed is in nothing that T3 sends');
    }),
  },
  {
    name: 'takes a command once, whatever a second one with its ID says',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { stream } = await follow(line, open);
      await t3.script(open, says('Once.'));
      const sent = message(open, 'Only once, please.');
      const first = await line.value(COMMAND, sent);
      assert.deepEqual(await line.value(COMMAND, { ...sent, messageId: randomUUID(), text: 'Twice?' }), first);
      await over(line, stream, sent.messageId);
      const said = (await line.value(THREAD, readOf(open))).messages.map((one: Json) => one.text);
      assert.deepEqual(said.slice(-2), ['Only once, please.', 'Once.']);
    }),
  },
  {
    name: 'starts a thread once, whatever a second start with its two IDs says, and names it both times',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows } = await follow(line, open);
      const { thread: other } = await line.value(THREAD, readOf(open));
      const sent = start(other, 'Count the pots, please.');
      await t3.script(sent.threadId, says('Nine.'));
      const first = await line.value(LAUNCH, sent);
      const again = await line.value(LAUNCH, { ...start(other, 'Twice?'), commandId: sent.commandId, threadId: sent.threadId });
      assert.deepEqual([first, again].map((one) => [one.threadId, one.resumed]), [[sent.threadId, false], [sent.threadId, true]]);
      await over(line, line.request(WATCH, { threadId: sent.threadId, acceptBoundedSnapshot: true }), sent.initialMessage.messageId);
      const { thread: made, messages } = fits(threadRead, await line.value(THREAD, readOf(sent.threadId)), 'the new thread');
      assert.deepEqual([made.projectId, made.createdBy, made.creationSource, made.worktreePath], [other.projectId, 'user', 'web', null]);
      assert.deepEqual(messages.map((one) => one.text), ['Count the pots, please.', 'Nine.']);
      await line.until('the new thread in the list', () => rowsOf(line, rows, sent.threadId).at(-1)?.status === 'completed');
    }),
  },
  {
    name: 'gives a new thread a worktree of its own from the branch its project is on, and makes no thread where that or its plan cannot be',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { thread: other } = await line.value(THREAD, readOf(t3.threads.open));
      const list = line.request(SHELL, SHORT_LIST);
      const { snapshot } = await line.until('the list', () => line.values(list)[0]);
      const { workspaceRoot: cwd } = snapshot.projects.find((one: Json) => one.id === other.projectId);
      const { refName } = fits(z.object({ refName: id }), await line.value(FOLDER, { cwd, localOnly: true }), 'the branch of a project');
      const noPlan = { ...other, modelSelection: { instanceId: 'no-such-plan', model: 'any' } };
      for (const [refused, words] of [
        [start(other, 'Paint the pots, please.', worktree('no-such-branch')), 'Base ref "no-such-branch" does not resolve to a commit in project '],
        [start(other, 'Paint the pots, please.', worktree(refName, refName)), `Branch "${refName}" already exists in project `],
        [start(other, 'Paint the pots, please.', worktree(refName, `${refName}/pots`)), `Branch "${refName}/pots" cannot be created in project `],
        [start(noPlan, 'Paint the pots, please.'), 'Provider instance "no-such-plan" is disabled for project '],
      ] as const) {
        const { _tag, error } = await line.refusal(LAUNCH, refused);
        assert.deepEqual([_tag, error._tag], ['Fail', 'OrchestrationV2ThreadLaunchError']);
        assert.ok(error.message.startsWith(words), error.message);
        assert.equal((await line.refusal(THREAD, readOf(refused.threadId))).error._tag, 'OrchestrationV2GetThreadProjectionError');
      }
      const sent = start(other, 'Paint the pots, please.', worktree(refName));
      await t3.script(sent.threadId, says('They are blue.'));
      assert.equal((await line.value(LAUNCH, sent)).threadId, sent.threadId);
      await over(line, line.request(WATCH, { threadId: sent.threadId, acceptBoundedSnapshot: true }), sent.initialMessage.messageId);
      const { thread: made } = fits(threadRead, await line.value(THREAD, readOf(sent.threadId)), 'the new thread');
      assert.ok(made.worktreePath && made.worktreePath !== cwd && made.branch && made.branch !== refName, JSON.stringify(made));
    }),
  },
  {
    name: 'holds a stream back while a client leaves it unacknowledged, and goes on after that',
    async check(t3) {
      const { open } = t3.threads;
      const token = await session(t3, READ, OPERATE);
      await onLine(t3, token, async (line) => {
        const stream = line.request(WATCH, { threadId: open, acceptBoundedSnapshot: true });
        await line.until('the thread so far', () => line.values(stream)[0]);
        await t3.script(open, says('One.', 'Two.', 'Three.', 'Four.'));
        const sent = message(open, 'Count, please.');
        await line.value(COMMAND, sent);
        await onLine(t3, token, async (other) => {
          await over(other, other.request(WATCH, { threadId: open, acceptBoundedSnapshot: true }), sent.messageId);
        });
        const chunks = () => line.frames.filter((one) => one._tag === 'Chunk' && one.requestId === stream).length;
        const held = chunks();
        assert.ok(held <= 8, `at most eight go out, not ${held}`);
        line.acknowledge(stream);
        await line.until('more after the acknowledgement', () => chunks() > held);
      }, { acknowledges: false });
    },
  },
  {
    name: 'lists all messages of a long turn while it runs, then the newest ones without a gap, and gives the whole thread part by part',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { stream } = await follow(line, open);
      const heard = (text: string) => line.until(`"${text}"`, () => line.values(stream).some(({ event }) => event?.payload.text === text), 60_000);
      /** What this app asks T3 for: messages without a hole between them. It puts them in order by their times. */
      const newest = async () => fits(threadRead, await line.value(THREAD, { ...readOf(open), acceptPrunedOffWindowMessages: undefined }), 'the newest messages');

      // More than the 500 things that T3 gives at once.
      const chairs = Array.from({ length: 520 }, (_, i) => `Chair ${i + 1}.`);
      const older = 'The chairs go in the dining room.';
      const recent = 'The tables go in the hall.';
      await t3.script(open, [{ show: older }, { say: 'One by one.' }, { wait: 2000 }, ...says(...chairs), { wait: 3000 }]);
      await line.value(COMMAND, message(open, 'Name each chair, please.'));
      await heard('One by one.');
      await t3.script(open, [{ show: recent }, ...says('Nobody.')]);
      const waits = message(open, 'And who sits on them?', { dispatchMode: { type: 'queue_after_active' } });
      await line.value(COMMAND, waits);
      await heard(chairs.at(-1)!);
      const turn = ['Name each chair, please.', 'One by one.', ...chairs];
      const working = await newest();
      const [running, waiting] = working.runs.slice(-2);
      const written = new Map(working.messages.filter((one) => one.runId === running.id).map((one) => [one.text, one.createdAt]));
      assert.deepEqual([...written.keys()].sort(), [...turn].sort(), 'all that was said in the turn that runs');
      assert.ok(turn.every((one, i) => i === 0 || written.get(turn[i - 1])! <= written.get(one)!), 'their times go up as they were said');
      assert.deepEqual([waiting.status, waiting.startedAt, waiting.userMessageId], ['queued', null, waits.messageId]);
      const queued = working.messages.find((one) => one.id === waits.messageId)!;
      assert.equal(queued.runId, waiting.id);
      assert.ok(queued.createdAt < written.get(chairs.at(-1)!)!, 'the one that waits has the time it was written');
      await over(line, stream, waits.messageId);

      const part = async (rest: string) => {
        const { status, data } = await http(t3, `/api/orchestration/threads/${encodeURIComponent(open)}/${rest}`, { token: await session(t3, READ) });
        assert.equal(status, 200, `a part of a thread is given, not ${status}: ${JSON.stringify(data).slice(0, 300)}`);
        return data;
      };
      const end = fits(newestPart, await part('bounded?compactTurnItems=1&compactItemBodies=1'), 'the newest part');
      const things = [...end.projection.visibleTurnItems];
      let [cursor, parts] = [end.historyCursor, 1];
      for (; cursor && parts < 50; parts++) {
        const { items, nextCursor } = fits(partBefore, await part(`history?${new URLSearchParams({ cursor, view: 'conversation' })}`), 'a part before');
        things.unshift(...items);
        cursor = nextCursor;
      }
      assert.ok(cursor === null && parts > 1, `a long thread comes in more than one part, and has a beginning: ${parts} parts`);
      const said = things.map(({ item }) => item).filter(isSaid);
      assert.deepEqual(said.slice(-turn.length - 2).map((one) => one.text), [...turn, 'And who sits on them?', 'Nobody.']);
      const ids = said.map((one) => one.messageId!);
      assert.equal(new Set(ids).size, ids.length, 'each message comes once');
      assert.deepEqual(working.messages.filter((one) => !ids.includes(one.id)), [], 'none that was listed before is missing');
      assert.ok(said.every((one, i) => i === 0 || said[i - 1].startedAt! <= one.startedAt!), 'they stand in the order of their time');
      assert.ok(said.every((one, i) => one.threadId === open && (i === 0 || said[i - 1].ordinal <= one.ordinal)), 'and of their numbers in the thread');

      const shown = (items: typeof things) => items.flatMap(({ item }) => {
        if (item.type !== 'dynamic_tool' || item.status !== 'completed' || !item.toolName?.endsWith('send_to_user')) return [];
        const result = z.object({ sentMessage: text, isError: z.literal(false).optional() }).safeParse(item.output);
        return result.success ? [result.data.sentMessage] : [];
      });
      const bounded = fits(newestPart, await part('bounded?compactTurnItems=1&compactItemBodies=1&deferWork=1'), 'the newest part for the plan');
      assert.ok(shown(bounded.projection.visibleTurnItems).includes(recent), 'bounded gives the text the agent just showed');
      let previous = bounded.historyCursor;
      const earlier: string[] = [];
      for (let n = 0; previous && n < 50; n++) {
        const query = new URLSearchParams({ cursor: previous, deferWork: '1', compactItemBodies: '1' });
        const page = fits(partBefore, await part(`history?${query}`), 'an earlier part for the plan');
        earlier.push(...shown(page.items));
        previous = page.nextCursor;
      }
      assert.ok(earlier.includes(older), 'history gives the text the agent showed before the long turn');

      const after = (await newest()).messages.map((one) => one.id);
      assert.ok(after.length > 1 && after.length < ids.length, `a part of the messages are the newest ones: ${after.length} of ${ids.length}`);
      assert.deepEqual(after, ids.slice(-after.length));
    }),
  },
  {
    name: 'has the newest message of either side in a read, however many steps came after them, also while the turn runs',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { stream } = await follow(line, open);
      await t3.script(open, [...says('Which chairs go?'), { wait: 20 }, ...says('I put the lamps away meanwhile.'), ...LONG_WORK, { wait: 1000 }]);
      const sent = message(open, 'Clear the shelves, please.');
      await line.value(COMMAND, sent);
      const read = async () => fits(threadRead, await line.value(THREAD, readOf(open)), 'a long thread');
      // The last look before the end of the turn comes after all that work.
      let during: Json;
      let isOver = false;
      const look = async () => {
        while (!isOver) {
          const now = await read();
          if ((LIVE_STATES as readonly string[]).includes(now.runs.at(-1)!.status)) during = now;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };
      const [run] = await Promise.all([over(line, stream, sent.messageId).finally(() => { isOver = true; }), look()]);
      assert.ok(during?.messages.some((one: Json) => one.runId === run.id && one.role === 'assistant' && !one.streaming),
        'what the agent finished last is in a read while its turn runs');
      const { messages, runs } = await read();
      const newest = (role: string) => messages.filter((one) => one.role === role).reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
      assert.deepEqual([newest('user').id, newest('assistant').text, runs.at(-1)!.id], [sent.messageId, 'I put the lamps away meanwhile.', run.id]);
    }),
  },
  {
    name: 'finds words in a whole thread, counts their places from the oldest on, and names the entries that hold them',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { stream } = await follow(line, open);
      const word = `crate${randomUUID().slice(0, 8)}`;
      // More entries than T3 names at once, and the last one holds the word twice.
      const texts = Array.from({ length: 24 }, (_, i) => `Box ${i + 1} is in ${word}.`);
      await t3.script(open, says(...texts, `${word.toUpperCase()} is full, so ${word} is closed.`));
      const sent = message(open, `Fill ${word}, please.`);
      await line.value(COMMAND, sent);
      const { id: runId } = await over(line, stream, sent.messageId);
      const find = async (query: string, at: object) => fits(threadSearch, await line.value(SEARCH, { threadId: open, query, ...at }), 'a search');
      const { messages } = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread');
      const ids = messages.filter((one) => one.runId === runId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((one) => one.id);
      assert.deepEqual([ids[0], ids.length], [sent.messageId, 26]);

      const places = new Map<number, string>();
      for (let at = 0; at < 27;) {
        const { totalMatches, match, navigation } = await find(word, { index: at });
        assert.equal(totalMatches, 27, 'each place counts, in small letters or large ones');
        assert.equal(match?.entryId, ids[Math.min(at, 25)], 'the entry of the place that was asked for');
        for (const one of navigation) places.set(one.startIndex, one.entryId);
        assert.equal(navigation.find((one) => one.entryId === ids[25])?.count ?? 2, 2);
        while (places.has(at) || at === 26) at++;
      }
      assert.deepEqual([...places].sort(([a], [b]) => a - b), ids.map((one, i) => [i, one]));

      // From an entry on, which is how this app finds what was written before it.
      const { match, navigation } = await find(word, { start: { entryId: ids[12], occurrence: 0 } });
      assert.deepEqual([match?.entryId, navigation.find((one) => one.entryId === ids[12])?.startIndex, navigation.some((one) => one.startIndex === 11)], [ids[12], 12, true]);
      assert.deepEqual(await find(`no${word}`, { index: 0 }), { totalMatches: 0, match: null, navigation: [] });

      // Each of them can be read whole by that ID. What a plan's program wrote goes by another name.
      for (const [messageId, text] of [[ids[0], sent.text], [ids[1], texts[0]]]) {
        const itemId = messageId.startsWith('message:provider:') ? messageId.replace('message:', 'turn-item:') : `turn-item:message:${encodeURIComponent(messageId)}`;
        const { item } = await line.value(ENTRY, { threadId: open, itemId });
        assert.deepEqual([item.messageId, item.text], [messageId, text]);
      }
    }),
  },
  {
    name: 'names the newest of the turns that a person undid, and when that was, next to the last one that stands',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { open } = t3.threads;
      const { rows, stream } = await follow(line, open);
      const turns: Json[] = [];
      // The last one has more steps than T3 looks at, and still leaves the one that stands in sight.
      for (const [text, ...steps] of [['Keep the blue one, please.', ...says('Kept.')], ['Throw the red one away.', ...says('It is gone.')],
        ['And the green one.', ...says('Gone too.'), ...LONG_WORK]] as [string, ...AgentStep[]][]) {
        await t3.script(open, steps);
        const sent = message(open, text);
        await line.value(COMMAND, sent);
        turns.push(await over(line, stream, sent.messageId));
      }
      const [stands, , last] = turns;
      await t3.goBack(open, 2);
      await line.until('the undone turn', () => line.values(stream).some(({ event }) => event?.type === 'run.updated'
        && event.payload.id === last.id && event.payload.status === UNDONE));
      const row = await line.until('the undone turn in the list', () => rowsOf(line, rows, open).find((one) => one.status === UNDONE));
      assert.deepEqual([row.latestRunId, row.activeRunId], [last.id, null]);
      const { messages, runs } = fits(threadRead, await line.value(THREAD, readOf(open)), 'the thread after that');
      assert.deepEqual(runs.slice(-2).map(({ id, status }) => [id, status]), [[stands.id, 'completed'], [last.id, UNDONE]]);
      // All that is undone was written between the two ends.
      const [before, until] = runs.slice(-2).map(({ completedAt }) => completedAt!);
      const written = (turn: Json) => messages.filter(({ runId }) => runId === turn.id).map(({ createdAt }) => createdAt);
      assert.ok(written(stands).every((at) => at <= before), 'what stands was written before its turn ended');
      assert.ok(written(last).length && written(last).every((at) => at > before && at <= until), 'what is undone was written after that');
    }),
  },
  {
    name: 'ends a stream the client interrupts, and only that one',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const stream = line.request(SHELL, SHORT_LIST);
      await line.until('the list', () => line.values(stream)[0]);
      line.interrupt(stream);
      const exit = await line.exit(stream);
      assert.ok(exit._tag === 'Failure' && exit.cause[0]._tag === 'Interrupt');
      line.acknowledge(stream);
      await line.value('server.getConfig');
      assert.equal(line.closed, false);
    }),
  },
  {
    name: 'describes itself, its agents and its addresses to a client that may read',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const config = fits(serverConfig, await line.value('server.getConfig'), 'the settings');
      const { environmentId } = (await http(t3, '/.well-known/t3/environment')).data;
      assert.equal(config.environment.environmentId, environmentId);
      const stream = line.request(SETTINGS, { omitKeybindings: true, workspaceSnapshotsOnDemand: true });
      assert.equal(settingsItem(await line.until('the settings', () => line.values(stream)[0])).type, 'snapshot');
    }),
  },
  {
    name: 'says what a new thread starts with, and sends all of it when a person changes something',
    check: async (t3) => onLine(t3, await session(t3, READ, OPERATE), async (line) => {
      const { settings: before } = fits(serverConfig, await line.value('server.getConfig'), 'the settings');
      const stream = line.request(SETTINGS, { omitKeybindings: true, workspaceSnapshotsOnDemand: true });
      await line.until('the settings', () => line.values(stream)[0]);
      const [defaultThreadEnvMode, defaultRuntimeMode] = [before.defaultThreadEnvMode === 'worktree' ? 'local' as const : 'worktree' as const, 'auto-accept-edits' as const];
      // With the first change T3 also moves in what its projects were set to by themselves, and says so.
      const after = { ...before, defaultThreadEnvMode, defaultRuntimeMode, projectSettingsFolded: true };
      await t3.set({ defaultThreadEnvMode, defaultRuntimeMode });
      try {
        const changed = await line.until('the change', () => line.values(stream).slice(1).map(settingsItem)
          .find((one) => one.type === 'settingsUpdated' && one.payload.settings.defaultRuntimeMode === defaultRuntimeMode && one.payload.settings.defaultThreadEnvMode === defaultThreadEnvMode));
        assert.deepEqual(changed.type === 'settingsUpdated' && changed.payload.settings, after);
        assert.deepEqual(fits(serverConfig, await line.value('server.getConfig'), 'the settings after that').settings, after);
      } finally {
        await t3.set({ defaultThreadEnvMode: before.defaultThreadEnvMode ?? null, defaultRuntimeMode: before.defaultRuntimeMode });
      }
    }),
  },
  {
    name: 'names the machines it links to, and says more to a client that may read access',
    check: async (t3) => onLine(t3, await session(t3, READ, 'access:read'), async (line) => {
      const { links } = await line.value('peerLinks.list');
      const { links: names } = await line.value('peerLinks.names');
      for (const link of links) fits(linkedMachine, link, 'a linked machine');
      assert.deepEqual(names, links.map(({ environmentId, label }: Json) => ({ environmentId, label })));
      if (t3.linked) assert.ok(links.some((one: Json) => one.environmentId === t3.linked));
    }),
  },
  {
    name: 'gets a pairing code for a machine it links to with full access, and for no other',
    check: async (t3) => onLine(t3, await session(t3, READ, 'access:write'), async (line) => {
      const { _tag, error } = await line.refusal('peerLinks.pairClient', { environmentId: randomUUID() });
      assert.deepEqual([_tag, error._tag, error.reason], ['Fail', 'PeerLinkError', 'unknown_link']);
      if (!t3.linked) return;
      const answer = fits(linkedPairing, await line.value('peerLinks.pairClient', { environmentId: t3.linked }), 'a pairing');
      assert.deepEqual([answer.type, answer.environmentId], ['credential', t3.linked]);
    }),
  },
];
