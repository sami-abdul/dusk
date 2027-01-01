import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, vi } from 'vitest';
import webpush from 'web-push';
import { WebSocketServer, type WebSocket } from 'ws';
import { Store } from '../../db.js';
import { createApp } from '../../index.js';
import { THIS_COMPUTER } from '../../own-devices.js';
import { linkedSource } from '../../t3-host/linked-source.js';
import { EnvironmentStore } from '../../t3-host/store.js';
import * as transport from '../../t3-host/transport.js';
import type { AuthSession, Environment } from '../../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../../types.js';

/** What a test opened, closed again by `cleanUp`, the last first. Each test file calls that after every test. */
export const cleanup: (() => void | Promise<void>)[] = [];
export async function cleanUp() {
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
}

/** Two hours ago, to the minute: the history reader reads the messages of the last two weeks. */
const START = Math.floor(Date.now() / 60_000) * 60_000 - 7_200_000;
/** The time so many minutes after the threads of a test began. */
export const at = (minute: number) => new Date(START + minute * 60_000).toISOString();
export const NEEDS = (ask: string) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;
export const DONE = 'All set.\n\nDONE\nNeeds operator: none\nDefault: none';
export const FAILED = (ask: string) => `It stopped.\n\nFAILED\nNeeds operator: ${ask}\nDefault: none`;

export type Said = {
  id: string; role: 'user' | 'assistant'; text: string; createdBy: string; createdAt: string; updatedAt: string; streaming: boolean;
  /** The run it belongs to. Left out, as by an older T3, the message names none. */
  runId?: string;
  delegatedCompletion?: object;
  /** The schedule that sent it. T3 names the person who made that schedule as the one who wrote it. */
  scheduledTaskId?: string;
  /** The thread whose agent sent it, on this machine, or on another one. */
  senderThreadId?: string;
  linkedSender?: object;
  /** T3 wrote it itself, to make a long conversation shorter once the person came back. */
  idleCompaction?: string;
};
export const said = (id: string, role: Said['role'], text: string, minute: number): Said => ({
  id, role, text, createdBy: role === 'user' ? 'user' : 'agent', createdAt: at(minute), updatedAt: at(minute), streaming: false,
});

/** A run of a thread as T3 lists it. */
type Run = Record<string, unknown> & { id: string; status?: unknown; startedAt?: string | null; completedAt?: string | null; userMessageId?: string };
/** The states of a run that is not over. T3 gives all messages of these with the newest ones. */
const LIVE = new Set<unknown>(['queued', 'preparing', 'starting', 'running', 'waiting']);

/** What was said to a question or an approval. */
type Answer = { answers?: Record<string, unknown>; decision?: string; feedback?: string };
/** A question or an approval as T3 keeps it: that an answer is awaited, and with an answer, which. */
export type Pending = Record<string, unknown> & Answer & { id: string; status: string; responseCapability?: { type: string; providerSessionId?: string; supportsFeedback?: boolean } };
/** The entry of a thread with the words of a question or an approval. */
type Asked = Record<string, unknown> & { id: string; type: string; requestId: string; status: string; questions?: object[] };
/** The entry of a thread with a sign-in that its agent waits for, or with a machine that T3 asks to connect. */
export type Wanted = Record<string, unknown> & { id: string; type: 'secret_request' | 'link_request'; status: string };
/** What T3 is given for a sign-in. */
export interface Given { threadId: string; turnItemId: string; answer: { type: 'save' | 'decline'; secret?: string; values?: Record<string, string> } }
/** An answer to a question or an approval, as Dusk sends it. */
export type Respond = Answer & { type: string; commandId: string; threadId: string; requestId: string };
/** What an agent asks leave for, as T3's entry has it for an agent of Codex. */
export const WISH = { requestKind: 'command', prompt: 'pnpm build', nativeItemRef: { driver: 'codex' }, options: [
  { decision: 'decline', label: 'Decline' }, { decision: 'acceptForSession', label: 'Always allow this session' }, { decision: 'accept', label: 'Approve' }] };

/** Long enough for all that T3 has sent, and what Dusk makes of it, to be through. */
export const later = () => new Promise((resolve) => setTimeout(resolve, 150));

/** A thread as T3 lists it: no message bodies, and every time it knows. */
export type Listed = Record<string, unknown> & { id: string; title: string };
export const listed = (id: string, title: string, extra: Record<string, unknown> = {}): Listed => ({
  createdBy: 'user', creationSource: 'web', id, projectId: 'project-1', title, providerInstanceId: 'claudeAgent',
  modelSelection: { instanceId: 'claudeAgent', model: 'model-1' }, runtimeMode: 'full-access', interactionMode: 'default',
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, forkedFrom: null,
  latestRunId: `run:${id}:1`, latestRunStartedAt: at(0), latestRunCompletedAt: at(1), activeRunId: null, status: 'completed',
  lastError: null, lastErrorClass: null, lastErrorCode: null, usageLimitResetAt: null, limitRecovery: null,
  pendingRuntimeRequest: null, latestVisibleMessage: null, latestUserMessageAt: at(0), latestUserAuthoredMessageAt: at(0),
  itemCount: 2, createdAt: at(0), updatedAt: at(1), archivedAt: null, settledOverride: null, settledAt: null, unsettledAt: null,
  snoozedUntil: null, deletedAt: null, ...extra,
});
export const project = (id: string, folder: string, identity: boolean) => ({
  id, title: folder, workspaceRoot: '/work/' + folder,
  repositoryIdentity: identity ? { canonicalKey: 'github.com/northwind/' + folder, provider: 'github', owner: 'northwind', name: folder } : null,
});

/**
 * Another machine's T3. It sends the messages a real T3 0.1.17 was recorded to send, in the same
 * order: the full list, then the details of the projects' repositories with an empty thread list.
 */
export async function anotherMachine(id = 'studio', name = 'Studio') {
  const token = randomUUID();
  const rows = new Map<string, Listed>();
  const messages = new Map<string, Said[]>();
  const requests = new Map<string, object[]>();
  const asked = new Map<string, Asked[]>();
  const siblings = new Map<string, (Record<string, unknown> & { id: string; type: string })[]>();
  const wanted = new Map<string, Wanted>();
  /** What T3 said to each command that answers a question. It takes the ID of one once. */
  const receipts = new Map<string, string | null>();
  const state = {
    sockets: 0, acks: 0,
    /** T3's number of the last thing that happened. It numbers list rows and threads' own messages alike. */
    sequence: 1,
    /** Live subscriptions to single threads, in order, by thread. */
    subscribed: [] as string[], interrupted: [] as string[],
    /** Full reads of single threads, in order, how many of the next ones fail, and what T3 does right after one. */
    reads: [] as string[], failReads: 0, afterRead: (_threadId: string) => {},
    /** When set, `getThreadProjection` answers wait for this promise before going out. */
    holdReads: null as Promise<void> | null,
    /** When set, `subscribeServerConfig` snapshot waits for this promise before going out. */
    holdCatalog: null as Promise<void> | null,
    /** Sends the repository details right after every full list, as T3 does while they are news. */
    detailsAfterList: true,
    /** The first message of a connection, when a test sets it. */
    firstMessage: null as object | null,
    /** T3 is slow to say what it holds of a thread that Dusk asks to follow. */
    slowToTell: false,
    /** The newest part of a thread does not have the sign-in that it waits for, and T3 does not say what one is for. */
    leavesOut: false, failEntries: 0,
    /** What T3 was asked to find in a thread, in order. Turned off, this T3 is from before it could search one. */
    finds: [] as string[], canSearch: true,
    /** T3 says of a thread that is read by itself all but how it stands. */
    hidesThread: false,
    /** A thread's own list of its runs, when it says more than the thread's row. */
    runs: new Map<string, Run[]>(),
    /** The folder of a thread as it was after each run, with the files that the run changed. */
    checkpoints: new Map<string, { runId: string; status: string; files: object[] }[]>(),
    /** What went wrong in a thread, which T3 lists for who begins to follow it. */
    wentWrong: new Map<string, object[]>(),
    /** How many commands an agent ran after a message, by the message's ID. */
    work: new Map<string, number>(),
    shown: new Map<string, { id: string; at: string; text: string }[]>(),
    /** How many entries of a thread, commands and all, T3 has in its newest part and looks through for one before. */
    window: Infinity, part: 40,
    /** A reply can arrive after the card appears, just before the plan reads the thread. */
    beforeNewest: (_threadId: string) => {},
    /** The reads of a conversation, in order, and how many of the next ones for a part fail. */
    talk: [] as ('newest' | 'bounded' | 'history')[], failParts: 0,
    /** What a part waits for, as on a slow line. It does not come when this fails. */
    parts: (async () => {}) as (kind: 'bounded' | 'history') => Promise<void>,
    /** What Dusk asked for with the thread list, on each connection. */
    listOptions: [] as object[],
    /** What T3 says of itself on each connection, where a test wants it other than usual. */
    settings: {} as object,
    /** The providers T3 advertises on each connection. */
    providers: [] as object[],
    /** A slow line: the list comes in this many pieces, one with each call of `piece`. The same for reads of threads. */
    pieces: 0, readPieces: 0,
    /** Turned off: nothing answers at its address. */
    away: false,
    /** The person ended Dusk's session in T3. */
    signedOut: false,
    /** Something in front of T3 lets nobody through any more, such as a sign-in page. */
    walled: false,
    /** How far this machine's clock is behind Dusk's. */
    behindMs: 0,
    /** The answers T3 was given, in order, and the same as commands with the IDs Dusk gave them. */
    answers: [] as string[], commands: [] as { threadId: string; messageId: string; text: string }[],
    /** The answers to questions and approvals T3 was given, in order. */
    responds: [] as Respond[],
    /** The agents' sessions, each with the folder it works in. */
    sessions: [{ id: 'session-1', driver: 'claude', status: 'running', cwd: '/work/website' }] as object[],
    /** What T3 was given for a sign-in, in order. */
    given: [] as Given[],
    /** T3 says that it took an answer once this is over. `null`: the connection breaks before it says so. */
    says: Promise.resolve() as Promise<void> | null,
    /** The connection breaks before an answer to a question or a sign-in gets to T3. */
    loses: false,
    /** Why T3 takes no answer to what still waited when Dusk read it. A function runs right before T3 would take it. */
    refuses: null as string | (() => string | null) | null,
    /** T3 stops while it takes an answer to a question or an approval, before that or right after it, and breaks off without a reason. */
    breaksOff: null as 'before' | 'after' | null,
    /** What T3 says in place of taking what it was given for a sign-in, made of that: a frame without the ID of the request. */
    quotes: null as ((given: string) => object) | null,
  };
  const server = createServer(async (req, res) => {
    if (state.away) return void req.socket.destroy();
    const respond = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (state.walled) return respond({ error: 'Sign in first' }, 403);
    if (req.url === '/.well-known/t3/environment') {
      return respond({ environmentId: id, label: name, platform: { machine: 'desktop' }, orchestrationProtocolVersion: 2 });
    }
    // It takes any pairing code.
    if (req.url === '/oauth/token') return respond({ access_token: token, token_type: 'Bearer', expires_in: 3600, scope: session.scopes.join(' ') });
    if (state.signedOut || req.headers.authorization !== 'Bearer ' + token) return respond({}, 401);
    if (req.url === '/api/auth/session') return respond({ authenticated: true, scopes: session.scopes });
    if (req.url === '/api/auth/websocket-ticket/rpc') return respond({ ticket: 'ticket-1', expiresAt: new Date(Date.now() - state.behindMs + 60_000).toISOString() });
    const url = new URL(req.url!, 'http://t3');
    const [, threadId = '', kind] = /^\/api\/orchestration\/threads\/([^/]+)\/(bounded|history)$/.exec(url.pathname) ?? [];
    if (!messages.has(decodeURIComponent(threadId))) return respond({ code: 'not_found', reason: 'thread_not_found' }, 404);
    state.talk.push(kind as 'bounded' | 'history');
    const comes = await state.parts(kind as 'bounded' | 'history').then(() => true, () => false);
    if (!comes || state.failParts > 0) { state.failParts -= Number(comes); return respond({ code: 'internal_error' }, 500); }
    const all = entries(decodeURIComponent(threadId));
    // T3 names a place by a text of its own, which nobody but T3 can read.
    const place = (from: number) => (from > 0 ? '+/ &?=' + Buffer.from(all[from].item.id).toString('base64') : null);
    if (kind === 'bounded') {
      const from = Math.max(0, all.length - state.window);
      return respond({ snapshotSequence: state.sequence, historyCursor: place(from), hasMoreHistory: from > 0,
        projection: { messages: [], turnItems: [], visibleTurnItems: all.slice(from) } });
    }
    const to = all.findIndex((_, index) => index > 0 && place(index) === url.searchParams.get('cursor'));
    if (to < 0 || (url.searchParams.get('view') !== 'conversation' && url.searchParams.get('deferWork') !== '1')) return respond({ code: 'invalid_request', reason: 'invalid_history_cursor' }, 400);
    const from = Math.max(0, to - state.part);
    respond({ items: all.slice(from, to).filter(({ item }) => 'text' in item || url.searchParams.get('deferWork') === '1'), nextCursor: place(from), hasMoreHistory: from > 0 });
  });
  const sockets = new WebSocketServer({ server, path: '/ws' });
  let socket: WebSocket | undefined;
  /** The open streams of the current connection: the thread list, and one per watched thread. */
  let streams = new Map<string, string>();
  /** A message that fills a slow line: its pieces still to come, and what T3 sent after it. */
  let slow: { left: string[]; behind: string[] } | null = null;
  const put = (frame: object, to = socket!) => {
    const text = JSON.stringify(frame);
    if (slow && to === socket) slow.behind.push(text);
    else to.send(text);
  };
  const putSlowly = (frame: object, pieces: number) => {
    const text = JSON.stringify(frame);
    const size = Math.ceil(text.length / pieces);
    slow = { left: Array.from({ length: pieces }, (_, i) => text.slice(i * size, (i + 1) * size)), behind: [] };
  };
  const chunk = (stream: string, ...values: unknown[]) => {
    const requestId = streams.get(stream);
    if (!requestId) return false;
    put({ _tag: 'Chunk', requestId, values });
    return true;
  };
  const list = () => ({ kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: state.sequence, threads: [...rows.values()],
    archivedThreads: [], projects: [project('project-1', 'website', false)] } });
  const details = () => ({ kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: state.sequence, threads: [],
    archivedThreads: [], projects: [project('project-1', 'website', true)] }, resolvedRepositoryIdentityRoots: ['/work/website'] });
  const runs = (threadId: string): Run[] => state.runs.get(threadId)
    ?? [{ id: `run:${threadId}:1`, status: rows.get(threadId)?.status, startedAt: rows.get(threadId)?.latestRunStartedAt as string }];
  /** A thread entry by entry. A person's message is one from when the agent began with it, a moment before its run. */
  const entries = (threadId: string) => (messages.get(threadId) ?? []).flatMap((m) => {
    if (m.delegatedCompletion) return [];
    const own = runs(threadId).find((r) => r.userMessageId === m.id);
    const run = own?.id === (m.runId ?? own?.id) ? own : undefined;
    // The message is an entry as soon as its run starts, while the run gets its time only once the agent works. The run
    // that a message waited for ends when it is sent into one that works.
    const began = run ? run.startedAt ?? (run.status === 'starting' ? new Date().toISOString() : null) : own?.completedAt;
    if (run && !began) return [];
    const time = began && began > m.createdAt ? new Date(Date.parse(began) - 24).toISOString() : m.createdAt;
    const item = { threadId, status: 'completed', startedAt: time, completedAt: time, updatedAt: time };
    return [
      { ...item, id: 'turn-item:message:' + m.id, type: m.role + '_message', messageId: m.id, text: m.text,
        ...(m.role === 'user' ? { createdBy: m.createdBy, scheduledTaskId: m.scheduledTaskId, senderThreadId: m.senderThreadId, linkedSender: m.linkedSender, idleCompaction: m.idleCompaction } : {}) },
      ...(state.shown.get(m.id) ?? []).map(({ id, at, text }) => ({
        ...item, id, startedAt: at, completedAt: at, updatedAt: at, type: 'dynamic_tool', toolName: 't3-code.send_to_user', output: { sentMessage: text },
      })),
      ...Array.from({ length: state.work.get(m.id) ?? 0 }, (_, i) => ({ ...item, id: `turn-item:command:${m.id}:${i}`, type: 'command_execution', output: 'ok' })),
    ];
  }).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .map((item, position) => ({ position, visibility: 'local', item: { ...item, ordinal: position + 1 } }));
  /** T3's search of one thread: each place of the words, the oldest first, and the entries around the one that was asked for. */
  const found = ({ threadId, query, index = 0, start }: { threadId: string; query: string; index?: number; start?: { entryId: string; occurrence: number } }) => {
    let totalMatches = 0;
    const all = entries(threadId).flatMap(({ item }) => {
      const count = 'text' in item ? item.text.toLowerCase().split(query.toLowerCase()).length - 1 : 0;
      if (!count) return [];
      totalMatches += count;
      return [{ entryId: (item as { messageId: string }).messageId, runId: null, startIndex: totalMatches - count, count }];
    });
    const named = start ? all.find(({ entryId }) => entryId === start.entryId) : undefined;
    const activeIndex = named?.startIndex ?? Math.min(index, Math.max(totalMatches - 1, 0));
    const active = all.findLastIndex(({ startIndex }) => startIndex <= activeIndex);
    // T3 goes round at both ends of the thread.
    const navigation = all.length <= 17 ? all : Array.from({ length: 17 }, (_, at) => all[(active - 8 + at + all.length) % all.length]).sort((a, b) => a.startIndex - b.startIndex);
    return { complete: true, snapshotSequence: state.sequence, totalMatches, activeIndex, match: all[active] ? { entryId: all[active].entryId, runId: null, occurrence: activeIndex - all[active].startIndex } : null, navigation };
  };
  const projection = (threadId: string, whole = true) => {
    const all = entries(threadId);
    const live = new Set(runs(threadId).filter((r) => LIVE.has(r.status)).map((r) => r.id));
    // A message that waits for its run, or was taken back before it, is no entry yet, but one of the messages.
    const older = whole ? [] : all.slice(0, -state.window).map(({ item }) => item.id);
    // T3 goes by the entries of its newest part. What has none there stands after all others.
    const places = new Map(all.slice(older.length).map(({ item }, place) => [item.id, place]));
    const place = (m: { id: string }) => places.get('turn-item:message:' + m.id) ?? all.length;
    return {
      // Only the list says when a person last wrote.
      ...(!state.hidesThread && { thread: { ...rows.get(threadId), latestUserMessageAt: undefined, latestUserAuthoredMessageAt: undefined } }),
      messages: (messages.get(threadId) ?? []).filter((m) => live.has(String(m.runId)) || !older.includes('turn-item:message:' + m.id))
        .sort((a, b) => (whole ? 0 : place(a) - place(b) || Date.parse(a.createdAt) - Date.parse(b.createdAt))),
      runtimeRequests: requests.get(threadId) ?? [], runs: runs(threadId), providerSessions: state.sessions,
      checkpoints: state.checkpoints.get(threadId) ?? [],
    };
  };
  const event = (threadId: string, type: string, payload: object) =>
    chunk(threadId, { kind: 'event', sequence: ++state.sequence, event: { type, payload } });
  /** A question or an approval is over. T3 says so of the request, then in the entry with the words, and then on its list. */
  const close = (threadId: string, requestId: string, how: Answer & { status: 'resolved' | 'expired' | 'cancelled' }) => {
    const request = { ...(requests.get(threadId) as Pending[]).find((one) => one.id === requestId)!, ...how, resolvedAt: new Date().toISOString() };
    requests.set(threadId, requests.get(threadId)!.map((one) => ((one as Pending).id === requestId ? request : one)));
    const entry = asked.get(threadId)?.find((one) => one.requestId === requestId);
    if (entry) {
      // An approval that got a no has the same word there as one that nobody answered.
      entry.status = how.decision === 'decline' || how.decision === 'cancel' ? 'cancelled' : how.status === 'resolved' ? 'completed' : how.status;
      if (how.answers) entry.questionAnswer = { requestId, answers: how.answers };
    }
    // T3 writes what a person said down as a message of theirs too, in the run that asked.
    const [id, text] = how.feedback ? [`approval-feedback:${requestId}`, how.feedback]
      : [`async-answer:${requestId}`, (entry?.questions as { id: string; question: string }[] | undefined)?.map((one) => `${one.question}\n${how.answers?.[one.id]}`).join('\n\n')];
    const isSaid = Boolean(how.answers || how.feedback);
    const row: Listed = { ...rows.get(threadId)!, status: 'running', pendingRuntimeRequest: null, updatedAt: request.resolvedAt,
      ...(isSaid ? { latestUserMessageAt: request.resolvedAt, latestUserAuthoredMessageAt: request.resolvedAt } : {}) };
    rows.set(threadId, row);
    if (isSaid) {
      const message = { ...said(id, 'user', text ?? '', 0), createdAt: request.resolvedAt, updatedAt: request.resolvedAt, runId: String(row.activeRunId) };
      messages.set(threadId, [...(messages.get(threadId) ?? []), message]);
      event(threadId, 'message.updated', message);
    }
    event(threadId, 'runtime-request.updated', request);
    if (entry) event(threadId, 'turn-item.updated', entry);
    chunk('list', { kind: 'thread.updated', sequence: ++state.sequence, location: 'active', thread: row });
  };
  /** Takes an answer to a question or an approval as T3 does. Returns why not, or null. */
  const respond = ({ commandId, threadId, requestId, answers, decision, feedback }: Respond): string | null => {
    if (receipts.has(commandId)) return receipts.get(commandId)!;
    const request = (requests.get(threadId) as Pending[] | undefined)?.find((one) => one.id === requestId);
    const { type, supportsFeedback } = request?.responseCapability ?? {};
    const refusal = !request ? `Runtime request ${requestId} was not found.`
      : request.status !== 'pending' ? `Runtime request ${requestId} is ${request.status}.`
      : feedback !== undefined && !(type === 'live' && supportsFeedback && decision === 'decline' && feedback.trim())
        ? 'Feedback requires a live approval that supports it and a decline decision.'
      : typeof state.refuses === 'function' ? state.refuses() : state.refuses;
    receipts.set(commandId, refusal);
    if (!refusal) close(threadId, requestId, { status: 'resolved', ...(answers && { answers }), ...(decision && { decision }), ...(feedback && { feedback }) });
    return refusal;
  };
  /** What T3 asked for is over. It says so in the entry and then on its list, or with `quietly` nowhere. */
  const wantsNoMore = (threadId: string, how: 'saved' | 'declined' | 'cancelled' | 'linked' | 'failed', { quietly = false, listOnly = false } = {}) => {
    const now = new Date().toISOString();
    const entry = wanted.get(threadId)!;
    const status = how === 'saved' || how === 'linked' ? 'completed' : how === 'failed' ? 'failed' : 'cancelled';
    wanted.set(threadId, { ...entry, status, [entry.type === 'link_request' ? 'linkStatus' : 'secretStatus']: how, completedAt: now, updatedAt: now });
    const row = { ...rows.get(threadId)!, pendingRuntimeRequest: null, updatedAt: now };
    rows.set(threadId, row);
    if (quietly) return;
    const sequence = ++state.sequence;
    if (!listOnly) chunk(threadId, { kind: 'event', sequence, event: { type: 'turn-item.updated', payload: wanted.get(threadId)! } });
    chunk('list', { kind: 'thread.updated', sequence, location: 'active', thread: row });
  };
  /** Takes what a person gives for a sign-in as T3 does. Returns T3's name of the reason why not, or null. */
  const take = ({ threadId, turnItemId, answer }: Given): string | null => {
    const entry = wanted.get(threadId);
    if (entry?.id !== turnItemId || entry.type !== 'secret_request') return 'not_found';
    if (entry.secretStatus !== 'pending') return 'already_answered';
    const refusal = typeof state.refuses === 'function' ? state.refuses() : state.refuses;
    if (refusal) return refusal;
    if (answer.type === 'save') {
      const fields = entry.fields as { name: string; optional?: boolean }[] | undefined;
      const names = Object.keys(answer.values ?? {});
      const fits = fields ? names.length > 0 && names.every((name) => fields.some((one) => one.name === name)) && fields.every((one) => one.optional || names.includes(one.name))
        : Boolean(answer.secret);
      if (!fits) return 'fields_mismatch';
    }
    wantsNoMore(threadId, answer.type === 'save' ? 'saved' : 'declined');
    return null;
  };
  sockets.on('connection', (client) => {
    socket = client;
    streams = new Map();
    slow = null;
    state.sockets++;
    client.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      if (frame._tag === 'Ack') { state.acks++; return; }
      if (frame._tag === 'Ping') return put({ _tag: 'Pong' }, client);
      if (frame._tag === 'Interrupt') {
        const stream = [...streams].find(([, requestId]) => requestId === frame.requestId)?.[0];
        if (stream) { streams.delete(stream); state.interrupted.push(stream); }
        return;
      }
      const { tag, payload } = frame;
      // Two Dusks can be connected at once, and each gets its own answers.
      const exit = (exit: object) => put({ _tag: 'Exit', requestId: frame.id, exit }, client);
      if (tag === 'orchestration.subscribeShell') {
        streams.set('list', frame.id);
        state.listOptions.push(payload);
        if (state.pieces) putSlowly({ _tag: 'Chunk', requestId: frame.id, values: [list()] }, state.pieces);
        else chunk('list', state.firstMessage ?? list());
        if (state.detailsAfterList) chunk('list', details());
        return;
      }
      if (tag === 'subscribeServerConfig') {
        streams.set('config', frame.id);
        const send = () => void chunk('config', { type: 'snapshot', config: { environment: { environmentId: id }, providers: state.providers, ...state.settings } });
        return state.holdCatalog ? void state.holdCatalog.then(send) : send();
      }
      if (tag === 'orchestration.subscribeThread') {
        streams.set(payload.threadId, frame.id);
        state.subscribed.push(payload.threadId);
        if (state.slowToTell) return;
        return void chunk(payload.threadId, { kind: 'snapshot', snapshotSequence: state.sequence,
          projection: { ...projection(payload.threadId), turnItems: [
            ...asked.get(payload.threadId) ?? [], ...siblings.get(payload.threadId) ?? [], ...state.wentWrong.get(payload.threadId) ?? [],
            ...(state.leavesOut ? [] : [wanted.get(payload.threadId)].filter((one) => one !== undefined))] } });
      }
      if (tag === 'orchestration.getThreadProjection') {
        state.reads.push(payload.threadId);
        // Only with this does T3 add messages from before its newest part. It leaves out others then.
        const whole = payload.acceptPrunedOffWindowMessages === true;
        if (!whole) { state.talk.push('newest'); state.beforeNewest(payload.threadId); }
        const fails = state.failReads > 0;
        if (fails) state.failReads--;
        const answer = fails ? { _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2ReadError' } } }
          : { _tag: 'Success', value: projection(payload.threadId, whole) };
        if (state.readPieces && !slow) putSlowly({ _tag: 'Exit', requestId: frame.id, exit: answer }, state.readPieces);
        else if (state.holdReads) void state.holdReads.then(() => { exit(answer); state.afterRead(payload.threadId); });
        else { exit(answer); return state.afterRead(payload.threadId); }
        return;
      }
      if (tag === 'orchestration.getTurnItem') {
        if (state.failEntries > 0) {
          state.failEntries--;
          return exit({ _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2ReadError' } } });
        }
        const all = [...asked.get(payload.threadId) ?? [], ...siblings.get(payload.threadId) ?? [], wanted.get(payload.threadId)];
        const said = entries(payload.threadId).find(({ item }) => item.id === decodeURIComponent(payload.itemId))?.item;
        return exit({ _tag: 'Success', value: { item: all.find((one) => one?.id === payload.itemId) ?? said ?? null } });
      }
      if (tag === 'orchestration.searchThread') {
        state.finds.push(payload.query);
        if (!state.canSearch) return exit({ _tag: 'Failure', cause: [{ _tag: 'Die', defect: `Unknown request tag: ${tag}` }] });
        return exit({ _tag: 'Success', value: found(payload) });
      }
      if (tag === 'secrets.answerRequest') {
        if (state.loses) return client.terminate();
        state.given.push(payload);
        const { quotes } = state;
        if (quotes) return void state.says?.then(() => put({ requestId: frame.id, ...quotes(JSON.stringify(payload.answer)) }, client));
        const reason = take(payload);
        if (!state.says) return client.terminate();
        // T3 can repeat in a refusal what it was given.
        return void state.says.then(() => exit(reason === null ? { _tag: 'Success' }
          : { _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag: 'SecretRequestError', reason, cause: payload.answer } }] }));
      }
      const taken = () => exit({ _tag: 'Success', value: { sequence: 2 } });
      if (tag !== 'orchestration.dispatchCommand') return taken();
      if (payload.type === 'runtime-request.respond') {
        if (state.loses) return client.terminate();
        state.responds.push(payload);
        const { breaksOff } = state;
        const refusal = breaksOff === 'before' ? null : respond(payload);
        if (breaksOff) return exit({ _tag: 'Failure', cause: [{ _tag: 'Interrupt' }] });
        if (!state.says) return client.terminate();
        return void state.says.then(refusal === null ? taken : () => exit({ _tag: 'Failure', cause: [{ _tag: 'Fail',
          error: { _tag: 'OrchestrationV2DispatchCommandError', message: refusal } }] }));
      }
      state.answers.push(`${payload.threadId}: ${payload.text}`);
      state.commands.push(payload);
      if (!state.says) return client.terminate();
      void state.says.then(taken);
    });
  });
  /** A thread's agent waits for an answer. T3 keeps that apart from the words. */
  const wait = (row: Listed, words: { type: string } & Record<string, unknown>, request: Partial<Pending>, said: Said[]) => {
    const pending = { id: `request-${row.id}`, status: 'pending', createdAt: row.updatedAt as string, ...request };
    rows.set(row.id, { ...row, status: 'waiting', activeRunId: `run:${row.id}:1`, pendingRuntimeRequest: pending });
    messages.set(row.id, said);
    requests.set(row.id, [pending]);
    asked.set(row.id, [{ id: `item-${pending.id}`, threadId: row.id, requestId: pending.id, status: 'waiting', ...words }]);
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  cleanup.push(async () => {
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const session = { token, scopes: ['orchestration:read', 'orchestration:operate'], expiresAt: Date.now() + 3_600_000 };
  return {
    id, name, origin, session, state, rows, messages,
    /** Adds or changes a thread, as T3 holds it. Nothing is sent. */
    hold(row: Listed, said: Said[] = messages.get(row.id) ?? [], pending: object[] = []) {
      rows.set(row.id, row);
      messages.set(row.id, said);
      requests.set(row.id, pending);
    },
    /**
     * Holds a thread whose agent asks something with T3's form, as T3 keeps it: that an answer is awaited, and in an entry
     * the words. Nothing is sent.
     */
    asks(row: Listed, questions: object[], request: Partial<Pending> = {}, said: Said[] = messages.get(row.id) ?? []) {
      wait(row, { type: 'user_input_request', questions }, { kind: 'user_input', responseCapability: { type: 'live', providerSessionId: 'session-1' }, ...request }, said);
    },
    /** Holds a thread whose agent asks leave for something, in the same way. */
    asksLeave(
      row: Listed,
      wish: { requestKind: string } & Record<string, unknown> = WISH,
      request: Partial<Pending> = {},
      said: Said[] = messages.get(row.id) ?? [],
      sibling?: (Record<string, unknown> & { id: string; type: string }) | null,
    ) {
      wait(row, { type: 'approval_request', ...wish }, { kind: wish.requestKind,
        responseCapability: { type: 'live', providerSessionId: 'session-1', supportsFeedback: true }, ...request }, said);
      if (sibling) siblings.set(row.id, [sibling]);
      else if (sibling === null) siblings.delete(row.id);
    },
    /** Sets or updates the sibling tool/action entry of a thread, and optionally emits it live. */
    setSibling(threadId: string, sibling: (Record<string, unknown> & { id: string; type: string }) | null, emit = true) {
      if (!sibling) { siblings.delete(threadId); return; }
      const existing = (siblings.get(threadId) ?? []).filter((one) => one.id !== sibling.id);
      siblings.set(threadId, [...existing, sibling]);
      if (emit) event(threadId, 'turn-item.updated', sibling);
    },
    /**
     * Holds a thread whose agent waits for a sign-in, or that asks to connect a machine, as T3 keeps it: in an entry, while
     * its list has no more than the ID. Nothing is sent.
     */
    wants(row: Listed, entry: object, said: Said[] = messages.get(row.id) ?? []): Wanted {
      const isLink = 'type' in entry && entry.type === 'link_request';
      const wants: Wanted = { id: `turn-item:asked:${row.id}`, threadId: row.id, runId: `run:${row.id}:1`, type: 'secret_request', status: 'waiting',
        startedAt: row.updatedAt, completedAt: null, updatedAt: row.updatedAt, [isLink ? 'linkStatus' : 'secretStatus']: 'pending', ...entry };
      rows.set(row.id, { ...row, status: 'running', activeRunId: `run:${row.id}:1`,
        pendingRuntimeRequest: { id: wants.id, kind: 'user_input', createdAt: row.updatedAt, blocking: true, userOnly: true } });
      messages.set(row.id, said);
      requests.set(row.id, []);
      wanted.set(row.id, wants);
      return wants;
    },
    wantsNoMore,
    /** T3 no longer has the entry of a sign-in. Nothing is sent. */
    forgets: (threadId: string) => { wanted.delete(threadId); },
    /** The words of a sign-in change, or come in another order. Nothing is sent. */
    rewants: (threadId: string, change: (entry: Wanted) => Wanted) => { wanted.set(threadId, change(wanted.get(threadId)!)); },
    /** The words of a question change, as when T3 asks again under the same ID. Nothing is sent. */
    rewords: (threadId: string, questions: object[]) => { asked.get(threadId)![0].questions = questions; },
    /** What the agent asks leave for changes, in the same way. */
    changesLeave: (threadId: string, wish: object) => { Object.assign(asked.get(threadId)![0], wish); },
    /**
     * An agent goes on to the next step of an approval, or T3 has other words for the one that waits: the request waits
     * under the same ID, and T3 says so. With a `createdAt` it is still the same asking.
     */
    asksLeaveNext(threadId: string, wish: object, createdAt = new Date().toISOString()) {
      const [entry] = asked.get(threadId)!;
      const pending = { ...requests.get(threadId)![0], status: 'pending', resolvedAt: null, decision: undefined, feedback: undefined, createdAt } as unknown as Pending;
      Object.assign(entry, wish, { status: 'waiting' });
      requests.set(threadId, [pending]);
      const row = { ...rows.get(threadId)!, status: 'waiting', pendingRuntimeRequest: pending, updatedAt: new Date().toISOString() };
      rows.set(threadId, row);
      event(threadId, 'runtime-request.updated', pending);
      event(threadId, 'turn-item.updated', entry);
      chunk('list', { kind: 'thread.updated', sequence: ++state.sequence, location: 'active', thread: row });
    },
    /** A question or an approval is over, and T3 says so. */
    closes: close,
    /** Sends messages on the thread list stream, in one frame. */
    send: (...values: unknown[]) => chunk('list', ...values),
    /** Sends news of T3's settings. */
    sendSettings: (...values: unknown[]) => chunk('config', ...values),
    /** Starts the same over a slow line. Nothing T3 sends meanwhile gets through before its last piece. */
    sendSlowly: (pieces: number, ...values: unknown[]) => putSlowly({ _tag: 'Chunk', requestId: streams.get('list'), values }, pieces),
    /** Sends messages on the thread list stream although an answer is still held back. */
    sendAnyway: (...values: unknown[]) => socket!.send(JSON.stringify({ _tag: 'Chunk', requestId: streams.get('list'), values })),
    piece() {
      const { left, behind } = slow!;
      socket!.send(left.shift()!, { fin: !left.length });
      if (left.length) return;
      slow = null;
      for (const text of behind) socket!.send(text);
    },
    details,
    /** A thread's row as T3 lists it now, or as it was at an earlier number. */
    updated: (row: Listed, sequence = ++state.sequence) => ({ kind: 'thread.updated', sequence, location: 'active', thread: row }),
    /** Sends an event on one thread's live stream, when Dusk still has it open. */
    live: (threadId: string, type: string, payload: object) => chunk(threadId, { kind: 'event', sequence: ++state.sequence, event: { type, payload } }),
    /** T3 ends one thread's live stream, and nothing else. */
    ends(threadId: string) {
      put({ _tag: 'Exit', requestId: streams.get(threadId), exit: { _tag: 'Success' } });
      streams.delete(threadId);
    },
    /** What keeps a connection open and says nothing about T3. */
    ping: () => socket!.ping(),
    drop: () => socket!.terminate(),
  };
}
export type Machine = Awaited<ReturnType<typeof anotherMachine>>;

function folder(name: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), name));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A place for an inbox database, removed after the test. */
export const database = () => path.join(folder('linked-threads-'), 'inbox.sqlite');

/** A reader that runs each query on T3's database, read-only, as the real one does, until a file says for which it is broken. */
const READER = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const broken = path.join(__dirname, 'broken');
fs.appendFileSync(path.join(__dirname, 'starts'), '.');
if (fs.existsSync(broken) && process.argv.at(-1).includes(fs.readFileSync(broken, 'utf8'))) {
  process.stderr.write('t3-history: SQLite: database is locked');
  process.exit(2);
}
const rows = new DatabaseSync(path.join(__dirname, 'statev2.sqlite'), { readOnly: true }).prepare(process.argv.at(-1)).all();
let out = JSON.stringify(rows);
const masked = path.join(__dirname, 'mask');
if (fs.existsSync(masked)) {
  for (const token of fs.readFileSync(masked, 'utf8').split('\\n').filter(Boolean)) out = out.replaceAll(token, '[masked:high-entropy]');
}
process.stdout.write(out);
process.exitCode = rows.length ? 0 : 1;
`;

/**
 * This computer's own T3 history, and the reader the kit installs for it. The reader can stop working
 * and work again.
 */
export function ownHistory(id = 'studio') {
  // The `t3` command is used only with a folder that T3 would name this way.
  const dir = path.join(folder('own-history-'), 'userdata');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'environment-id'), id);
  writeFileSync(path.join(dir, 't3-history'), READER, { mode: 0o755 });
  const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'));
  cleanup.push(() => db.close());
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT,
      provider_instance_id TEXT, default_provider TEXT, updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT,
      ordinal INTEGER, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT,
      streaming INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider TEXT,
      provider_instance_id TEXT, status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE projection_projects (project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT);
    INSERT INTO projection_projects VALUES ('project-1', 'website', NULL, NULL, NULL);
    CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT, node_id TEXT,
      provider_turn_id TEXT, kind TEXT, status TEXT, created_at TEXT, resolved_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_sessions (provider_session_id TEXT PRIMARY KEY, thread_id TEXT, provider TEXT,
      status TEXT, model TEXT, updated_at TEXT, payload_json TEXT);
    INSERT INTO orchestration_v2_projection_provider_sessions VALUES ('session-1', NULL, 'claude', 'running', NULL, NULL, '{"cwd":"/work/website"}');
  `);
  return {
    config: { t3EnvironmentId: id, t3DataDir: dir, t3HistoryBin: path.join(dir, 't3-history') } satisfies Partial<RuntimeConfig>,
    /** Adds a question that an agent asks in a thread, as T3 stores it under the ID of its runtime request. */
    ask(threadId: string, requestId: string, question: string, options: string[]) {
      this.asks(threadId, requestId, [{ id: 'q1', header: 'Header', question, options: options.map((label) => ({ label })) }]);
    },
    /** Adds or changes what an agent asks with T3's form. */
    asks(threadId: string, requestId: string, questions: object[]) {
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, NULL, 1, 'user_input_request', 'waiting', ?, ?)`)
        .run(`item-${requestId}`, threadId, at(1), JSON.stringify({ requestId, createdAt: at(1), questions }));
    },
    /** Adds or changes what T3 asks for on its card for a sign-in, as its entry has it. */
    wants(threadId: string, { id, type, status, ...entry }: Wanted) {
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, NULL, 1, ?, ?, ?, ?)`)
        .run(id, threadId, type, status, at(1), JSON.stringify({ createdAt: at(1), ...entry }));
    },
    /** A question was answered. */
    answered(requestId: string, answers: object) {
      db.prepare(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed',
        payload_json = json_set(payload_json, '$.questionAnswer', json(?)) WHERE turn_item_id = ?`)
        .run(JSON.stringify({ requestId, answers }), `item-${requestId}`);
    },
    /** Adds what an agent asks leave for, or its next step under the same ID, as T3 stores both, at this minute. */
    asksLeave(
      threadId: string,
      requestId: string,
      wish: { requestKind: string } & Record<string, unknown> = WISH,
      minute = 1,
      sibling?: (Record<string, unknown> & { id: string; type: string; status?: string }) | null,
    ) {
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, NULL, 1, 'approval_request', 'waiting', ?, ?)`)
        .run(`item-${requestId}`, threadId, at(minute), JSON.stringify({ type: 'approval_request', requestId, ...wish }));
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, NULL, NULL, ?, 'pending', ?, NULL, ?)`)
        .run(requestId, threadId, wish.requestKind, at(minute), JSON.stringify({ responseCapability: { type: 'live', providerSessionId: 'session-1', supportsFeedback: true } }));
      if (sibling) this.putSibling(threadId, sibling, minute);
    },
    /** Stores or updates a sibling turn item in T3's database, at this minute. */
    putSibling(threadId: string, sibling: Record<string, unknown> & { id: string; type: string; status?: string }, minute = 1) {
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          sibling.id, threadId, typeof sibling.runId === 'string' ? sibling.runId : null,
          typeof sibling.ordinal === 'number' ? sibling.ordinal : 2,
          sibling.type, sibling.status ?? 'running', at(minute), JSON.stringify(sibling),
        );
    },
    /** Makes the history reader mask these exact strings on output after SQLite runs, as `t3-history` masks high-entropy IDs. */
    masks: (...tokens: string[]) => writeFileSync(path.join(dir, 'mask'), tokens.join('\n')),
    /** An approval is over at this minute, by what a person said or without that. */
    decided(requestId: string, { status = 'resolved', ...said }: { status?: string; decision?: string; feedback?: string }, minute = 2) {
      const isNo = !said.decision || said.decision === 'decline' || said.decision === 'cancel';
      db.prepare('UPDATE orchestration_v2_projection_turn_items SET status = ? WHERE turn_item_id = ?').run(status === 'expired' ? status : isNo ? 'cancelled' : 'completed', `item-${requestId}`);
      db.prepare('UPDATE orchestration_v2_projection_runtime_requests SET status = ?, resolved_at = ?, payload_json = json_patch(payload_json, ?) WHERE runtime_request_id = ?')
        .run(status, at(minute), JSON.stringify({ status, ...said }), requestId);
    },
    /** What T3's own tool says of a question: its words, and the ones of a thread that wait. */
    questions: (requestId: string): object[] => JSON.parse((db.prepare('SELECT payload_json AS json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?')
      .get(`item-${requestId}`) as { json: string }).json).questions,
    open: (threadId: string) => (db.prepare(`SELECT json_extract(payload_json, '$.requestId') AS id FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND status = 'waiting'`).all(threadId) as { id: string }[]).map(({ id }) => id),
    /** Adds or changes a thread as T3 stores it. With its runs, T3 has an entry for each message that an agent began with. */
    hold(row: Listed, messages: readonly Said[], runs: readonly Run[] = []) {
      db.exec('BEGIN');
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_threads VALUES (?, 'project-1', ?, 'claudeAgent', 'claude', ?, ?, NULL, NULL)`)
        .run(row.id, row.title, String(row.updatedAt), JSON.stringify({ createdBy: row.createdBy, settledAt: row.settledAt, pullRequests: row.pullRequests }));
      db.prepare('DELETE FROM orchestration_v2_projection_messages WHERE thread_id = ?').run(row.id);
      for (const m of messages) {
        db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, ?, 0, ?, ?, ?)')
          .run(m.id, row.id, m.role, m.createdAt, m.updatedAt,
            JSON.stringify({ createdBy: m.createdBy, scheduledTaskId: m.scheduledTaskId, senderThreadId: m.senderThreadId, linkedSender: m.linkedSender, idleCompaction: m.idleCompaction,
              text: m.text, updatedAt: m.updatedAt, streaming: m.streaming, runId: m.runId }));
        const own = runs.find(({ userMessageId }) => userMessageId === m.id);
        const startedAt = own ? own.startedAt ?? own.completedAt : m.createdAt;
        if (runs.length && startedAt) db.prepare('INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, 1, ?, ?, ?, ?)')
          .run(`item-${m.id}`, row.id, m.runId ?? null, `${m.role}_message`, 'completed', m.updatedAt, JSON.stringify({ messageId: m.id, runId: m.runId, startedAt }));
      }
      for (const [ordinal, run] of runs.entries()) {
        const asked = messages.find(({ id }) => id === run.userMessageId)?.createdAt ?? run.startedAt ?? row.updatedAt as string;
        db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'claude', 'claudeAgent', ?, ?, ?, ?)`)
          .run(run.id, row.id, ordinal, String(run.status), asked, run.completedAt ?? null, JSON.stringify(run));
      }
      db.exec('COMMIT');
    },
    /** Changes T3's database itself, as another version of T3 does. */
    change: (sql: string) => db.exec(sql),
    /** The reader stops reading, or only queries that hold these words, or reads again. */
    breaks: (words = '') => writeFileSync(path.join(dir, 'broken'), words),
    works: () => rmSync(path.join(dir, 'broken'), { force: true }),
    /** The kit installs another version of the reader. */
    replaces: () => writeFileSync(path.join(dir, 't3-history'), READER + '// Another version.\n'),
    /** How often the reader was started. */
    starts: () => statSync(path.join(dir, 'starts'), { throwIfNoEntry: false })?.size ?? 0,
    /** T3 writes something that no card or conversation shows, now or so many milliseconds from now. */
    stores: (inMs = 0) => utimesSync(path.join(dir, 'statev2.sqlite'), new Date(Date.now() + inMs), new Date(Date.now() + inMs)),
  };
}

/** Signs a phone up for the alerts of an inbox, before the asks of a test, so each of them alerts it. */
export function signUp(dbPath: string) {
  const seed = new Store(dbPath);
  seed.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
  seed.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(at(0));
  seed.close();
  return dbPath;
}

/**
 * Pairs the inbox of a database with a machine, as Connections does: over this computer, over the
 * network, or both. A network address of a test's machine is on this computer too, which Dusk itself refuses.
 * `firstAddedAt` is when a machine that was connected again was so for the first time.
 */
export function pair(dbPath: string, by: Partial<Record<'local' | 'lan', Pick<Machine, 'id' | 'name' | 'origin'> & { session: AuthSession }>>,
  addedAt = at(0), firstAddedAt?: string) {
  const t3 = (by.local ?? by.lan)!;
  const routes = (['local', 'lan'] as const).flatMap((kind) => (by[kind] ? [{ kind, origin: by[kind].origin, latencyMs: null,
    mode: 'rpc' as const, health: 'unknown' as const, successes: 0, checkedAt: null, lastSuccessAt: null }] : []));
  const machine: Environment = {
    id: t3.id, name: t3.name, kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: false,
    linkOut: 'app', addedAt, firstAddedAt, t3Version: null, switchedAt: 0, routes,
  };
  const seed = new Store(dbPath);
  const environments = new EnvironmentStore(seed.db, dbPath);
  for (const { kind } of routes) environments.pair(machine, kind, by[kind]!.session);
  seed.close();
  signUp(dbPath);
  if (by.lan && !vi.isMockFunction(transport.target)) {
    const { target } = transport;
    vi.spyOn(transport, 'target').mockImplementation((origin) => target(origin, 'local'));
  }
}

/**
 * Dusk, with the other machine paired. Alerts go to `alerts` in place of a push service. `config` says
 * which T3 this computer has: without it, none, and no history reader either. Nothing runs by the clock,
 * except the quick watch of this computer's T3 when `watchMs` says how often. `readers` read what a person writes, also to the
 * maintenance agent, and what an agent asks, in place of a plan.
 */
export async function dusk(t3: Machine | null, dbPath = database(), config: Partial<RuntimeConfig> = {}, watchMs?: number,
  readers: Pick<NonNullable<Parameters<typeof createApp>[0]>, 'readAnswer' | 'readAsk' | 'readEnding' | 'readMaintenance' | 'lookStep' | 'flowOpen'> = {}) {
  if (t3) pair(dbPath, { local: t3 });
  const alerts: string[] = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (_device, payload) => {
    alerts.push(JSON.parse(String(payload)).cardId);
    return { statusCode: 201, body: '', headers: {} };
  });
  const none = path.join(path.dirname(dbPath), 'none');
  const { app, store, sync, environments, pulls } = await createApp({ dbPath, disableTimer: true, fastWatchIntervalMs: watchMs, ...readers, configOverride: {
    t3EnvironmentId: 'this-device', t3DataDir: none, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null }, ...config,
  } });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  cleanup.push(close);
  /** Asks the server as the page does. */
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url: '/api' + url, payload });
    return { status: res.statusCode, body: res.json() };
  };
  /** The threads' cards the page has, on the list, snoozed, hidden and closed, by thread title. Of two on one thread, the one that waits. */
  const board = async () => {
    const waits = (card: InboxCard) => Number(card.status === 'open' || card.status === 'snoozed');
    const cards = ((await call('GET', '/snapshot')).body.cards as InboxCard[]).filter((card) => card.threadId);
    return Object.fromEntries(cards.sort((a, b) => waits(a) - waits(b)).map((card) => [card.threadTitle, card]));
  };
  const feed = async () => (await app.inject('/api/environments/feed')).json() as {
    cards: InboxCard[]; threads: { threadId: string; title: string; status: string; stale: boolean }[]; environments: { status: string }[];
    providers: { instanceId: string }[] };
  const threads = async () => (await feed()).threads.map((t) => t.threadId).sort();
  const cards = async () => (await feed()).cards.map((c) => c.id.split('/')[1]).sort();
  /** Every stored ask of the other machine: its thread, its state and why it closed. */
  const asks = () => Object.fromEntries((store.db.prepare(
    'SELECT native_thread_id AS thread, ask_id AS ask, status, resolution_note AS note FROM environment_asks ORDER BY ask_id'
  ).all() as { thread: string; ask: string; status: string; note: string | null }[])
    .map((row) => [row.thread + '/' + row.ask, row.note ?? row.status]));
  /**
   * Waits until Dusk shows this thread title and its machine is connected: everything T3 sent before it has then been
   * applied, and T3 takes what Dusk asks. The list comes first, and on a slow computer the connection takes a while longer.
   */
  const shows = (title: string) => vi.waitFor(async () =>
    expect((await feed()).threads.filter((t) => !t.stale).map((t) => t.title)).toContain(title), { timeout: 5000 });
  /** Answers the ask a thread's card shows, as the page does. Returns the HTTP status and any refusal. */
  const answer = async (threadId: string, message: string) => {
    const card = (await feed()).cards.find((c) => linkedSource(c)?.threadId === threadId)!;
    const sent = await call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, {
      message, clientRequestId: randomUUID(), expectedAskMessageId: card.askMessageId });
    return [sent.status, sent.body.error];
  };
  return { app, store, sync, environments, pulls, call, board, feed, threads, cards, asks, shows, alerts, answer, close, dbPath };
}
