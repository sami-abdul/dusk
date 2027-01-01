import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import path from 'node:path';
import { vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import * as address from '../t3-host/address.js';
import type { ShellThread } from '../t3-host/types.js';
import {
  CLIENTS, COMMAND, ENTRY, FOLDER, LAUNCH, LIVE_STATES, REFRESH, SCOPE_FOR, SEARCH, SECRET, SETTINGS, SHELL, THREAD, UNDONE, WATCH, fits, isSubagent, listItem, listRow,
  messageStep, settingsItem, threadItem, threadRead, type AgentStep,
} from './t3-contract.js';

/*
 * A stand-in for T3's server and its `t3` command. What it allows, refuses and answers is what T3
 * 0.1.17 and 0.1.18 were seen to do on two linked machines. `t3-contract.ts` holds that as a list of
 * checks, which this one has to pass and which real T3 servers are asked too. Besides:
 * - A code T3 makes for a linked machine allows at most what the asking session may do.
 * - A session's token says in plain sight which session it is. T3 cannot end one on a linked machine.
 * - The `t3` command makes codes and sessions in T3's own data, so the server knows them at once. It
 *   ends any session of its own T3, also while that T3 is closed. A server that runs then closes the
 *   sockets of that session, within a second.
 *
 * A test says only what it is about. The stand-in fills in the rest as T3 does, and refuses to send
 * what T3 never sends. A message a test puts into a row of the list goes into its thread, where T3
 * has it, and the row says null. A turn that a row names is one of the thread's from then on. It began
 * at that moment unless the test says when, and an agent's message belongs to the turn it was begun in.
 */

export const date = '2026-01-01T00:00:00.000Z';
export const ask = { id: 'ask-id', role: 'assistant' as const, updatedAt: date, text: 'NEEDS YOU\nNeeds operator: Pick a colour\nDefault: wait' };
export const row: ShellThread = { id: 'same-thread', title: 'Build a layout', status: 'completed', providerInstanceId: 'provider',
  modelSelection: { model: 'model-1' }, updatedAt: date, latestVisibleMessage: ask, createdBy: 'user' };
export const catalog = { instanceId: 'provider', driver: 'test', enabled: true, status: 'ready', auth: { status: 'authenticated' },
  checkedAt: date, models: [{ slug: 'model-1', name: 'First', isCustom: false }] };

type Fields = Record<string, any>;
/**
 * A thread as this T3 holds it: what a test said of its row, what was said, done and asked in it, the words of what was
 * asked and what went wrong, how many tools the agent used after a message and before the next, and which message it listed ahead of which.
 */
interface Held { told: Fields; messages: Fields[]; runs: Fields[]; requests: Fields[]; entries: Fields[]; tools: Map<string, number>;
  place: 'list' | 'archived' | 'deleted'; ahead: Set<string> }

const project = { id: 'project-1', title: 'website', workspaceRoot: '/work/website', createdAt: date, updatedAt: date };
const isLive = (status: string) => (LIVE_STATES as readonly string[]).includes(status);
/** The turn a row speaks of: the one a test names, or else the last there was. A thread without any is idle. */
const latestTurn = ({ told, runs }: Held): string | null =>
  told.latestRunId !== undefined ? told.latestRunId : told.status === 'idle' ? null : told.activeRunId ?? runs.at(-1)?.id ?? 'first-run';
/** A thread's row in the list, with everything T3 says there. It never carries a message. */
function rowOf(held: Held): Fields {
  const { told } = held;
  const latestRunId = latestTurn(held);
  const latest = held.runs.find((one) => one.id === latestRunId);
  return {
    createdBy: 'user', creationSource: 'web', projectId: project.id, runtimeMode: 'full-access', interactionMode: 'default',
    forkedFrom: null, status: 'completed', latestRunId, latestRunStartedAt: latest?.startedAt ?? null, latestRunCompletedAt: latest?.completedAt ?? null,
    lastError: null, usageLimitResetAt: null, limitRecovery: null, activeRunId: null, pendingRuntimeRequest: null, latestUserMessageAt: null, latestUserAuthoredMessageAt: null,
    itemCount: 2, createdAt: date, updatedAt: date, archivedAt: null, settledOverride: null, settledAt: null, unsettledAt: null,
    snoozedUntil: null, deletedAt: null, branch: null, worktreePath: null, ...told, latestVisibleMessage: null,
    modelSelection: { instanceId: told.providerInstanceId, ...told.modelSelection },
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: told.id, ...told.lineage },
  };
}
const works = (row: Fields) => isLive(row.status) || row.pendingRuntimeRequest !== null;
/**
 * What T3 leaves out when a client asks it to: subagents that do nothing, and settled threads beyond the 25
 * newest. Such a one stays when it is pinned, snoozed or at work, or when a listed subagent came from it.
 */
function shortened(rows: Fields[], { omitIdleSubagents, omitOlderSettled }: Fields): Fields[] {
  const now = new Date().toISOString();
  const [oldest] = rows.filter((row) => row.settledAt && !isSubagent(row)).map((row) => row.settledAt).sort().slice(-25);
  const shown = rows.filter((row) => works(row) || (isSubagent(row) ? !omitIdleSubagents
    : !omitOlderSettled || !row.settledAt || row.settledAt >= oldest || row.pinnedAt || row.snoozedUntil > now));
  const parents = new Set(shown.filter(isSubagent).map(({ lineage }) => lineage.parentThreadId));
  return rows.filter((row) => shown.includes(row) || parents.has(row.id));
}
/** The command that answers what an agent asks. */
const RESPOND = 'runtime-request.respond';
/** What only the list says of a thread. */
const LIST_ONLY = ['status', 'latestRunId', 'latestRunStartedAt', 'latestRunCompletedAt', 'lastError', 'usageLimitResetAt', 'activeRunId', 'pendingRuntimeRequest',
  'latestVisibleMessage', 'latestUserMessageAt', 'latestUserAuthoredMessageAt', 'itemCount'];
/** When a message was begun. What a test gives without that was written in one go. */
const begun = (message: Fields): string => message.createdAt ?? message.updatedAt;
/**
 * The turn a message is in. An agent's is in the one it was begun in. A person's is in the one it
 * started, or in the one that ran when it was written. Null when a test tells of no such turn.
 */
function turnOf(message: Fields, runs: Fields[]): string | null {
  const started = runs.find((one) => one.userMessageId === message.id);
  if (started) return started.id;
  const at = begun(message);
  const latest = runs.findLast((one) => one.startedAt && one.startedAt <= at);
  return latest && (message.role !== 'user' || !latest.completedAt || latest.completedAt > at) ? latest.id : null;
}
/** A message as T3 says it. */
const written = (threadId: string, message: Fields, runs: Fields[]): Fields => ({
  threadId, streaming: false, attachments: [], createdBy: message.role === 'user' ? 'user' : 'agent', runId: turnOf(message, runs),
  creationSource: message.role === 'user' ? 'web' : 'provider', createdAt: begun(message), ...message,
});
const ran = (threadId: string, run: Fields): Fields => ({
  threadId, userMessageId: 'asked', rootNodeId: 'root:' + run.id, requestedAt: run.startedAt ?? date, startedAt: null, completedAt: null, ...run,
});
/** The one session of the agents of a stand-in. */
const agents = { id: 'session-1', driver: 'acp', status: 'running', cwd: project.workspaceRoot };
const requested = (request: Fields): Fields => ({ status: 'pending', resolvedAt: null, responseCapability: { type: 'live', providerSessionId: agents.id }, ...request });
/** Everything T3 says when it is asked about one thread, all of it empty until something is there. */
const NOTHING = Object.fromEntries(['runs', 'messages', 'runtimeRequests', 'attempts', 'nodes', 'subagents', 'providerSessions',
  'providerThreads', 'providerTurns', 'plans', 'turnItems', 'checkpointScopes', 'checkpoints', 'contextHandoffs', 'contextTransfers',
  'visibleTurnItems'].map((list) => [list, []]));
/** Puts something into a list by its ID, in place of what had that ID. */
const put = (list: Fields[], item: Fields) => (list.some((one) => one.id === item.id)
  ? list.map((one) => (one.id === item.id ? { ...one, ...item } : one)) : [...list, item]);
/** Puts a message where T3 lists it: behind all that came before it, and ahead of what still waits for its turn. */
function putMessage(held: Held, message: Fields) {
  const waits = ({ id }: Fields) => held.runs.some((run) => run.userMessageId === id && run.status === 'queued');
  const all = put(held.messages, message);
  held.messages = [...all.filter((one) => !waits(one)), ...all.filter(waits)];
}
/** How many of a thread's newest items T3 looks at, and how many turns that a person started it goes back. */
const LOOKS_AT = { once: 75, watched: 500, turns: 10 };
/**
 * What T3 sends of a thread. It looks at the newest items, where a message is one and so is each use of a tool.
 * - Somebody who asks once and says that fewer messages will do also gets, from before those, what each turn began with
 *   that T3 looked at, the last thing its agent said in it, and the newest message anybody sent the agent.
 * - Somebody who asks for the `whole` gets every message of a turn that is not over, and of the others only what the
 *   items hold. So does somebody who begins to watch. For them the items go back further, unless none of them is a
 *   person's message that started a turn.
 * What comes from before the items stands behind the rest, by when it was written. T3 does not say that it left anything
 * out. Of the turns that a person undid, only the last is there, while nothing followed it.
 */
export function inSight(messages: Fields[], runs: Fields[], tools: ReadonlyMap<string, number> = new Map(), watched = false, whole = watched) {
  const outside = new Set(runs.filter(({ status }) => status === UNDONE || status === 'queued').map(({ id }) => id));
  const items = messages.filter(({ runId }) => !outside.has(runId))
    .flatMap((one) => [one, ...Array.from({ length: tools.get(one.id) ?? 0 }, (): Fields => ({ runId: one.runId }))]);
  const starts = (one: Fields) => one.createdBy === 'user' && runs.some(({ userMessageId }) => userMessageId === one.id);
  const looksAt = items.slice(watched && items.slice(-LOOKS_AT.watched).some(starts) ? -LOOKS_AT.watched : -LOOKS_AT.once);
  const oldest = looksAt.filter(starts).at(-LOOKS_AT.turns);
  const shown = new Set(oldest ? looksAt.slice(looksAt.indexOf(oldest)) : looksAt);
  const turns = runs.filter((run) => run === runs.at(-1) || isLive(run.status) || looksAt.some(({ runId }) => runId === run.id));
  for (const { id, status, userMessageId } of turns) {
    const own = messages.filter(({ runId }) => runId === id);
    const last = own.findLast(({ role, streaming }) => role === 'assistant' && !streaming);
    const added = (one: Fields) => (whole ? isLive(status)
      : one.id === userMessageId || one === last || (isLive(status) && (one.role === 'user' || one.streaming)));
    own.filter(added).forEach((one) => shown.add(one));
  }
  const [sent] = messages.filter(({ role }) => role === 'user').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (sent && !whole) shown.add(sent);
  const all = messages.filter((one) => shown.has(one));
  return { runs: turns, messages: [...all.filter((one) => looksAt.includes(one)),
    ...all.filter((one) => !looksAt.includes(one)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))] };
}
/** T3 never changes the order of messages it has listed, also when a read in between held fewer of them. */
function inOrder({ ahead }: Held, messages: Fields[]) {
  messages.forEach(({ id: later }, i) => messages.slice(0, i).forEach(({ id: one }) => {
    if (ahead.has(`${later} ${one}`)) throw new Error(`T3 listed ${later} ahead of ${one}, and never lists them the other way round after that`);
    ahead.add(`${one} ${later}`);
  }));
}
/** A stream goes this many messages ahead of what the client acknowledged. T3 holds back the others. */
const AHEAD = 8;
/** How many of the things in a thread are in its newest part, and in each part before it, where T3 gives a thread part by part. */
const NEWEST = 500, BEFORE = 1000;

/** What T3 lists a session by: a name, and below it what the client says it runs on. */
interface Client { label?: string; os?: string; deviceType: string }
export interface Session { token: string; scopes: string[]; expiresAt: number; sessionId: string; client: Client }
/** T3's sessions last 30 days. */
const A_MONTH = 30 * 24 * 3600;
export const session = (scopes = ['orchestration:read', 'orchestration:operate'], seconds = A_MONTH): Session => {
  const sessionId = randomUUID(), expiresAt = Date.now() + seconds * 1000;
  const claims = { v: 1, kind: 'session', sid: sessionId, sub: 'one-time-token', scopes, method: 'bearer-access-token', iat: Date.now(), exp: expiresAt };
  return { token: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + randomUUID(), scopes, expiresAt, sessionId, client: { deviceType: 'desktop' } };
};

/** What a pairing code made in T3 allows. */
export const T3_SCOPES = ['orchestration:read', 'orchestration:operate', 'terminal:operate', 'relay:read', 'access:read', 'access:write', 'relay:write'];

/** What a stand-in asks of the one it links to. */
interface Peer { id: string; state: { label: string }; up(): boolean; makeCode(scopes?: string[], label?: string): string }

/** A machine a T3 links to, as `peerLinks.list` and `t3 environment list` report it. */
export interface Link {
  environmentId: string;
  label: string;
  status: string;
  access?: string;
  urls: string[];
  /** The stand-in that machine is, which T3 asks for a pairing code. Without one, nothing answers there. */
  peer?: Peer;
  /** Why that machine gives no code although it answers: its T3 is too old, says no, or cannot be reached from this T3. */
  refuses?: 'version' | 'refused' | 'unreachable';
  [field: string]: unknown;
}

const wire = ({ peer: _peer, refuses: _refuses, ...link }: Link) => link;
const success = (value: object) => ({ _tag: 'Success', value });
const fail = (_tag: string, more: object) => ({ _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag, message: 'refused', ...more } }] });
const die = (defect: string) => ({ _tag: 'Failure', cause: [{ _tag: 'Die', defect }] });
const failure = (reason: string) => fail('PeerLinkError', { reason });

export type StandIn = Awaited<ReturnType<typeof standInT3>>;

export async function standInT3(id: string, cleanup: (() => void | Promise<void>)[]) {
  /** Every code and session this T3 knows, and each secret it ever gave out. */
  const codes = new Map<string, { scopes: string[]; label?: string }>();
  const sessions = [session()];
  const secrets: string[] = [sessions[0].token];
  const tickets = new Map<string, { asking: Session; until: number }>();
  /** The threads this T3 holds. */
  const threads = new Map<string, Held>();
  /** The projects it lists. Each is a repository with the branches of `state.branches`. */
  const projects = new Map<string, Fields>([[project.id, project]]);
  /** T3's number of the last thing that happened. */
  let sequence = 1;
  const isNew = (threadId: string): Held =>
    ({ told: { ...row, id: threadId }, messages: [], runs: [], requests: [], entries: [], tools: new Map(), place: 'list', ahead: new Set() });
  hold(row);
  const main = threads.get(row.id)!;
  let links: Link[] = [];
  /** T3's data, where the `t3` command leaves its codes and sessions. Set once the command is installed. */
  let data: string | null = null;
  let up = true;
  const saveLinks = () => { if (data) writeFileSync(path.join(data, 'links'), JSON.stringify(links.map(wire)) + '\n'); };

  const state = { reads: 0, reject: false, sockets: 0, acks: 0,
    pings: 0, answerHeartbeat: true, sent: [] as Record<string, unknown>[],
    /** Every start that made a thread. */
    started: [] as Fields[],
    /**
     * What gets lost of the next message or start: T3's answer to it, or the command before T3 has it. The connection breaks with
     * it. Or the reason: T3 made the thread, and says only that something failed. Or the words of a start as well: T3 made the
     * thread and failed on its first message, which the same start brings later.
     */
    loses: null as 'answer' | 'command' | 'reason' | 'words' | null,
    /** The branches of its projects. The first is checked out. Without any there is no commit yet, and T3 checks no base then. */
    branches: ['main', 'spring-sale'],
    /** What a new thread starts with. A new T3 is set like this. */
    settings: { defaultModelSelection: null, fallbackModelSelection: null, defaultRuntimeMode: 'full-access',
      newWorktreesStartFromOrigin: true, projectSettingsOverrides: {}, projectSettingsFolded: false } as Fields,
    /** The messages of the first thread, and its turns. */
    set messages(messages: Fields[]) {
      inOrder(main, main.messages);
      main.messages = messages;
      read(row.id);
    },
    set lastMessage(message: object) { main.messages = [message]; },
    set runs(runs: object[]) { main.runs = runs; },
    /** What T3 says of that thread where it is asked about it, when a test sets it. */
    thread: null as object | null,
    /** Fields of that thread's row in the list. */
    get shell(): Fields { return main.told; },
    set shell(fields: Fields) { hold({ ...row, ...fields }); },
    /** Runs while T3 answers a full read, before the answer goes out. */
    beforeRead: null as (() => void) | null,
    /** How many of the next reads of a single step fail. */
    failSteps: 0,
    /** Runs once T3 has looked up a single step, before the answer goes out. With false none does. */
    afterStep: null as (() => boolean | void) | null,
    /** How long T3 gets a folder ready for the turn of a new message, before its agent starts. */
    preparesMs: 0,
    /** What T3 says it can do. Before 0.1.12 it only lists linked machines, which is `peerLinks` alone. An older T3 knows none. */
    capabilities: { peerLinks: true, linkClientPairing: true } as Record<string, unknown> | null,
    /** The name the descriptor gives this T3. */
    label: id,
    /** The plans of this T3. */
    plans: [catalog] as Fields[],
    /** What the program of a plan says that T3 does not know yet. T3 hears it once it is asked to look again. */
    program: {} as Fields,
    /** How long the thread list's first snapshot waits before it goes out. */
    shellDelayMs: 0,
    /** Holds that snapshot until it settles, when a test sets it. */
    shellGate: null as Promise<void> | null,
    /** Holds the answers to every request of a kind until it settles, when a test sets it. */
    gates: {} as Record<string, Promise<void> | undefined>,
    /** Ends each new connection at once and answers everything else, as behind a proxy that passes no sockets. */
    hangsUp: false,
    /** The machines this T3 links to. */
    get links() { return links; },
    set links(value: Link[]) { links = value; saveLinks(); },
    /** Linking machines is turned off in this T3. */
    linksOff: false,
    /** Holds every linked-machine answer until it settles, when a test sets it. */
    linksGate: null as Promise<void> | null,
    /** How long T3 waits for a linked machine that does not answer. */
    unreachableMs: 20,
    /** Permissions this T3 hands out to nobody, whatever the code allows. It leaves them out without a word. */
    withheld: [] as string[],
    /** The most a code of this T3 allows, when a test sets it. T3's "Read only" codes allow reading alone. */
    codesAllow: null as string[] | null,
    /** How long a session it gives lasts, in seconds. */
    sessionSeconds: A_MONTH,
    /** Holds its answer to a pairing code, with the session made, until it settles, when a test sets it. */
    tradeGate: null as Promise<void> | null,
    /** How long it takes to say whether a session is good. */
    sessionDelayMs: 0,
    /** Takes every web request and answers none, as T3 does while it hangs. */
    hangs: false,
    /** What this T3 says about its own T3 Connect address, when it has T3 Connect. */
    connect: null as Record<string, unknown> | null,
    /** Where this T3 says it can be reached on its networks. */
    endpoints: [{ kind: 'tailnet', httpBaseUrl: 'https://workstation.example.ts.net' }],
    /** The machines it was asked for a pairing code of, and the codes it was handed, right or wrong. */
    pairClientAsked: [] as string[], codesTried: [] as string[],
    /** Every HTTP path it was asked for, and every RPC request's tag, in order. */
    paths: [] as string[], calls: [] as string[] };

  /** The permissions and the name that a code or a session of the `t3` command carries, null when there is none or it ended. */
  const fromCommand = (kind: 'code' | 'session', value: string | undefined) => {
    const number = /^(?:code|cli-token)-(\d+)$/.exec(value ?? '')?.[1];
    if (!data || !number) return null;
    const read = (what: string) => readFileSync(path.join(data!, what + '-' + number), 'utf8').trim();
    try { return { scopes: read(kind).split(' ').filter(Boolean), label: read('label') || undefined }; } catch { return null; }
  };
  /** Makes a code, with the name that its client gets in the list. T3's own page makes one without, and `t3 pair` calls it that. */
  const makeCode = (scopes = T3_SCOPES, label?: string) => {
    const code = 'code-' + randomUUID();
    codes.set(code, { scopes: scopes.filter((scope) => !state.codesAllow || state.codesAllow.includes(scope)), label });
    secrets.push(code);
    return code;
  };
  /** What a code allows. It works no more once it is spent. */
  const allowedBy = (code: string) => codes.get(code) ?? fromCommand('code', code);
  const spend = (code: string) => {
    codes.delete(code);
    if (data && fromCommand('code', code)) rmSync(path.join(data, code), { force: true });
  };
  /** The sessions that work: those it gave that did not run out and that neither it nor its command ended. */
  const live = () => sessions.filter((s) => s.expiresAt > Date.now() && !(data && existsSync(path.join(data, 'ended-' + s.sessionId))));
  const sessionOf = (authorization: string | undefined): Session | undefined => {
    const token = authorization?.replace(/^Bearer /, '');
    const own = live().find((s) => s.token === token);
    const { scopes = [], label } = (own ? null : fromCommand('session', token)) ?? {};
    return own ?? (token && scopes.length
      ? { token, scopes, expiresAt: Date.now() + 60_000, sessionId: token.replace('token-', ''), client: { label, deviceType: 'bot' } } : undefined);
  };
  /** T3 closes the sockets of a session that is over, whoever ended it. */
  const hangUp = () => { for (const [client, { asking }] of lines) if (!sessionOf(asking.token)) client.close(1000); };
  const describe = () => ({
    environmentId: id, label: state.label, platform: { os: 'linux', arch: 'x64', machine: 'desktop' }, serverVersion: '0.1.17',
    orchestrationProtocolVersion: 2, ...(state.capabilities ? { capabilities: state.capabilities } : {}),
  });
  const invalid = (reason: string) => ({ _tag: 'EnvironmentAuthInvalidError', code: 'auth_invalid', reason });
  /** Whether this T3 has an answer to a method at all. */
  const knows = (tag: string) => tag in SCOPE_FOR
    && (!tag.startsWith('peerLinks.') || Boolean(state.capabilities?.[tag === 'peerLinks.list' ? 'peerLinks' : 'linkClientPairing']));

  const server = createServer(async (req, res) => {
    const respond = (body: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const refuse = (reason: string) => respond(invalid(reason), 401);
    const needs = (requiredScope: string) => respond({ _tag: 'EnvironmentScopeRequiredError', code: 'insufficient_scope', requiredScope }, 403);
    let body = '';
    for await (const chunk of req) body += chunk;
    state.paths.push(req.url!.split('?')[0]);
    if (state.hangs) return;
    if (req.url === '/.well-known/t3/environment') return respond(describe());
    if (req.url === '/oauth/token') {
      const params = new URLSearchParams(body);
      const code = params.get('subject_token') ?? '';
      const requested = (params.get('scope') ?? '').split(' ');
      state.codesTried.push(code);
      const allowed = allowedBy(code);
      if (!allowed) return refuse('invalid_credential');
      const granted = requested.filter((scope) => allowed.scopes.includes(scope) && !state.withheld.includes(scope));
      // T3 keeps a code that allows nothing of what was asked.
      if (!granted.length) return respond({ _tag: 'EnvironmentRequestInvalidError', code: 'invalid_request', reason: 'scope_not_granted' }, 400);
      spend(code);
      const given = session(granted, state.sessionSeconds);
      // The name of the code wins over the client's own. What the client says it runs on stands below either.
      given.client = { label: allowed.label ?? params.get('client_label') ?? undefined, os: params.get('client_os') ?? undefined,
        deviceType: params.get('client_device_type') ?? 'unknown' };
      sessions.push(given);
      secrets.push(given.token);
      await state.tradeGate;
      return respond({ access_token: given.token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        token_type: 'Bearer', expires_in: state.sessionSeconds, scope: granted.join(' ') });
    }
    const asking = state.reject ? undefined : sessionOf(req.headers.authorization);
    // T3 answers this with 200 whatever it says, also to somebody it does not know.
    if (req.url === '/api/auth/session') {
      if (state.sessionDelayMs) await new Promise((resolve) => setTimeout(resolve, state.sessionDelayMs));
      return respond(asking ? { authenticated: true, scopes: asking.scopes, permissions: asking.scopes, sessionMethod: 'bearer-access-token',
        sessionId: asking.sessionId, expiresAt: new Date(asking.expiresAt).toISOString() } : { authenticated: false });
    }
    if (!asking) return refuse(req.headers.authorization ? 'invalid_credential' : 'missing_credential');
    if (req.url === '/api/auth/websocket-ticket/rpc' && req.method === 'POST') {
      const ticket = randomUUID();
      const until = Date.now() + 5 * 60_000;
      tickets.set(ticket, { asking, until });
      return respond({ ticket, expiresAt: new Date(until).toISOString() });
    }
    if (req.url === '/api/auth/clients/revoke' && req.method === 'POST') {
      if (!asking.scopes.includes('access:write')) return needs('access:write');
      const { sessionId } = JSON.parse(body);
      const ended = sessions.findIndex((one) => one.sessionId === sessionId);
      if (ended >= 0) sessions.splice(ended, 1);
      hangUp();
      return respond({ revoked: ended >= 0 });
    }
    if (req.url === '/api/connect/link-state') {
      if (!asking.scopes.includes('relay:read')) return needs('relay:read');
      return respond(state.connect ?? { linked: false, cloudUserId: null, relayUrl: null, tunnelHostname: null });
    }
    const [, named = '', kind] = /^\/api\/orchestration\/threads\/([^/]+)\/(bounded|history)\?/.exec(req.url!) ?? [];
    if (kind) {
      if (!asking.scopes.includes('orchestration:read')) return needs('orchestration:read');
      const held = threads.get(decodeURIComponent(named));
      if (!held || held.place === 'deleted') return respond({ _tag: 'EnvironmentResourceNotFoundError', code: 'not_found', reason: 'thread_not_found' }, 404);
      const all = thingsOf(held);
      // A part names the place where the one before it ends, in words that only T3 can read.
      const place = (at: number) => (at > 0 ? Buffer.from(all[at].item.id).toString('base64url') : null);
      if (kind === 'bounded') {
        const from = Math.max(0, all.length - NEWEST);
        return respond({ snapshotSequence: sequence, historyCursor: place(from), hasMoreHistory: from > 0,
          projection: { ...read(held.told.id, []), visibleTurnItems: all.slice(from) } });
      }
      const cursor = new URL(req.url!, 'http://localhost').searchParams.get('cursor');
      const to = cursor ? all.findIndex((_, at) => place(at) === cursor) : -1;
      if (to < 0) return respond({ _tag: 'EnvironmentRequestInvalidError', code: 'invalid_request', reason: 'invalid_history_cursor' }, 400);
      const from = Math.max(0, to - BEFORE);
      const conversation = new URL(req.url!, 'http://localhost').searchParams.get('view') === 'conversation';
      return respond({ items: all.slice(from, to).filter(({ item }) => !conversation || item.type !== 'dynamic_tool'), nextCursor: place(from), hasMoreHistory: from > 0 });
    }
    respond({ _tag: 'NotFound' }, 404);
  });

  /** A client's connection and the streams it has open. `ahead` counts what it did not acknowledge. */
  interface Stream { tag: string; threadId?: string; ahead: number; held: Fields[][];
    /** What the client asked the list to leave out, and the threads it was told of. */
    options: Fields; told: Set<string> }
  const lines = new Map<WebSocket, { asking: Session; streams: Map<string, Stream> }>();
  /** The connection that streams the thread list. Others ask one thing and close. */
  let socket: WebSocket;
  const chunk = (client: WebSocket, requestId: string, stream: Stream, values: Fields[]) => {
    if (stream.ahead >= AHEAD) return void stream.held.push(values);
    stream.ahead++;
    client.send(JSON.stringify({ _tag: 'Chunk', requestId, values }));
  };
  /**
   * What one client gets when the list changes. When a subagent works and the client's short list left out the
   * thread it came from, T3 sends the whole list again.
   */
  function forList({ options, told }: Stream, value: Fields): Fields {
    const { thread } = value;
    const parent = thread && isSubagent(thread) && works(thread) ? thread.lineage.parentThreadId : null;
    const again = parent && (options.omitIdleSubagents || options.omitOlderSettled) && !told.has(parent);
    const sent = again ? list(options) : value;
    if (sent.snapshot && !sent.resolvedRepositoryIdentityRoots) told.clear();
    if (parent) told.add(parent);
    for (const one of sent.thread ? [sent.thread] : sent.snapshot?.threads ?? []) told.add(one.id);
    if (sent.kind === 'thread.removed') told.delete(sent.threadId);
    return sent;
  }
  /** Tells everybody who has this stream open, as T3 does. Says how many that are. */
  const tell = (tag: string, threadId: string | undefined, ...values: Fields[]) => {
    let heard = 0;
    for (const [client, { streams }] of lines) {
      for (const [requestId, stream] of streams) {
        if (stream.tag !== tag || stream.threadId !== threadId) continue;
        heard++;
        chunk(client, requestId, stream, tag === SHELL ? values.map((value) => forList(stream, value)) : values);
      }
    }
    return heard;
  };

  /** Keeps a thread as T3 does, from a row a test gives. Returns the row as T3 sends it. */
  function hold(fields: Fields): Fields {
    const held = threads.get(fields.id) ?? isNew(fields.id);
    threads.set(fields.id, held);
    held.told = { ...fields, latestVisibleMessage: null };
    held.place = 'list';
    if (fields.latestVisibleMessage) putMessage(held, fields.latestVisibleMessage);
    // What T3's own card asks for is an entry of the thread and no request, though the list names it as one.
    const asks = fields.pendingRuntimeRequest;
    if (asks && !asks.userOnly) held.requests = put(held.requests, { status: 'pending', ...asks });
    const id = latestTurn(held);
    if (id) {
      const { status = 'completed', updatedAt, latestRunStartedAt, latestRunCompletedAt } = fields;
      const known = held.runs.find((one) => one.id === id) ?? { startedAt: ['preparing', 'queued'].includes(status) ? null : updatedAt };
      held.runs = put(held.runs, { id, status, startedAt: latestRunStartedAt !== undefined ? latestRunStartedAt : known.startedAt ?? null,
        completedAt: latestRunCompletedAt ?? (isLive(status) ? null : known.completedAt ?? updatedAt) });
      const newest = held.runs.at(-1)!.id;
      if (newest !== id) throw new Error(`T3's list tells of the newest turn, which is ${newest} and not ${id}`);
    }
    const sent = rowOf(held);
    fits(listRow, sent, 'a thread in the list');
    return sent;
  }
  /** A thread's turns as T3 counts them, oldest first. What an agent wrote before the first of them had one of its own. */
  const turnsOf = ({ messages, runs }: Held): Fields[] => {
    const first = messages.filter((one) => one.role === 'assistant').map(begun).sort()[0];
    const earlier = first && !runs.some((one) => one.startedAt && one.startedAt <= first);
    return [...(earlier ? [{ id: 'earlier-run', status: 'completed', startedAt: first, completedAt: first }] : []), ...runs]
      .map((one, i) => ({ ordinal: i + 1, ...one }));
  };
  /** What was said in a thread, as its parts list it: a person's message where its turn began, and none that still waits for one. */
  function thingsOf(held: Held): { position: number; visibility: string; item: Fields }[] {
    const turns = turnsOf(held);
    const messages: Fields[] = held.messages.flatMap((one) => {
      const { id, role, runId, createdBy, text, createdAt, updatedAt } = written(held.told.id, one, turns);
      const turn = turns.find((run) => run.userMessageId === id);
      const at = turn?.startedAt ?? (['queued', 'cancelled'].includes(turn?.status) ? null : createdAt);
      return at ? [{ id: 'turn-item:message:' + id, threadId: held.told.id, type: role + '_message', status: 'completed', runId, messageId: id, text,
        ...(role === 'user' && { createdBy }), startedAt: at, completedAt: at, updatedAt }] : [];
    });
    const shown = held.entries.filter((one) => one.type === 'dynamic_tool');
    return [...messages, ...shown].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map((item, position) => ({ position, visibility: 'local', item: { ...item, ordinal: position + 1 } }));
  }
  /**
   * What T3 says of one thread to somebody who asks once, or who begins to watch it. With `whole` it was not told that
   * fewer messages will do.
   */
  function read(threadId: string, fields = ['messages', 'runs', 'runtimeRequests', 'turnItems'], watched = false, whole = watched): Fields {
    const held = threads.get(threadId)!;
    const { requests, tools } = held;
    inOrder(held, held.messages);
    const row = rowOf(held);
    const own = Object.fromEntries(Object.entries(row).filter(([field]) => !LIST_ONLY.includes(field)));
    const asked = (field: string, list: Fields[]) => (fields.includes(field) ? { [field]: list } : {});
    const turns = turnsOf(held);
    const { messages, runs } = inSight(held.messages.map((one) => written(threadId, one, turns)), turns, tools, watched, whole);
    const all = { ...NOTHING, thread: { ...own, ...(held === main ? state.thread : {}) }, updatedAt: row.updatedAt,
      ...asked('messages', messages), ...asked('runtimeRequests', requests.map(requested)), ...asked('turnItems', held.entries),
      ...asked('runs', runs.map((one) => ran(threadId, one))), ...asked('providerSessions', [agents]) };
    fits(threadRead, all, 'a thread');
    return all;
  }

  /** What a test wants T3 to send, with everything else T3 says there. T3 then holds it too. */
  function complete(tag: string, value: Fields): Fields {
    if (tag === SHELL) {
      // It is kept, so a thread that comes back is still the one a test speaks of.
      const gone = value.kind === 'thread.removed' ? threads.get(value.threadId) : undefined;
      if (gone) gone.place = 'deleted';
      if (value.kind === 'project.removed') projects.delete(value.projectId);
      const changed = value.project && { ...project, ...projects.get(value.project.id), ...value.project };
      if (changed) projects.set(changed.id, changed);
      return { sequence: ++sequence, ...(changed ? {} : { location: 'active' }), ...value, ...(changed && { project: changed }),
        ...(value.thread ? { thread: hold(value.thread) } : {}) };
    }
    if (tag === SETTINGS) {
      if (value.type === 'providerStatuses') state.plans = value.payload.providers;
      if (value.type === 'settingsUpdated') {
        // A choice that was taken back is left out. With its first change T3 also moves in what its projects were set to.
        const { defaultThreadEnvMode, ...others } = { ...state.settings, projectSettingsFolded: true, ...value.payload.settings };
        state.settings = { ...others, ...(defaultThreadEnvMode && { defaultThreadEnvMode }) };
      }
      return value.type === 'settingsUpdated' ? { ...value, payload: { settings: state.settings } } : value;
    }
    if (tag !== WATCH) return value;
    const threadId = value.threadId ?? row.id;
    if (value.kind === 'snapshot') {
      const { messages = [], runs = [], runtimeRequests = [] } = value.projection;
      inOrder(threads.get(threadId)!, messages);
      const turns = turnsOf({ ...threads.get(threadId)!, messages, ...(runs.length && { runs }) });
      return { ...value, snapshotSequence: ++sequence, historyCursor: null, hasMoreHistory: false, latestLocalTurnOrdinal: null, projection: {
        ...read(threadId, []), messages: messages.map((one: Fields) => written(threadId, one, turns)),
        runs: turns.map((one) => ran(threadId, one)), runtimeRequests: runtimeRequests.map(requested),
      } };
    }
    const { type, payload } = value.event;
    const held = threads.get(threadId)!;
    const known = (list: Fields[]) => list.find((one) => one.id === payload.id);
    let said = payload;
    if (type === 'message.updated') { putMessage(held, payload); said = written(threadId, known(held.messages)!, turnsOf(held)); }
    if (type.startsWith('run.')) { held.runs = put(held.runs, payload); said = ran(threadId, known(turnsOf(held))!); }
    if (type === 'runtime-request.updated') { held.requests = put(held.requests, payload); said = requested(known(held.requests)!); }
    if (type === 'turn-item.updated') { held.entries = put(held.entries, { threadId, ...payload }); said = known(held.entries)!; }
    return { kind: 'event', sequence: ++sequence, event: { id: randomUUID(), threadId, type, occurredAt: date, payload: said } };
  }
  const CHECKS: Record<string, (value: Fields) => unknown> = { [SHELL]: listItem, [WATCH]: threadItem, [SETTINGS]: settingsItem };
  /** T3 sends this to everybody who follows it. Throws at what T3 never sends, or when nobody follows. */
  function update(tag: string, ...values: Fields[]) {
    const sent = values.map((value) => complete(tag, value));
    sent.forEach(CHECKS[tag]);
    if (!tell(tag, tag === WATCH ? values[0].threadId ?? row.id : undefined, ...sent)) throw new Error(`Nobody follows ${tag}`);
  }
  const list = (options: Fields): Fields => ({ kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: sequence, eventLogId: 'events-1',
    archivedThreads: [], projects: [...projects.values()], threads: shortened([...threads.values()].filter((one) => one.place === 'list').map(rowOf), options) } });
  /**
   * T3 learned about the repositories. It says so to everybody with the list open, for each project as it is done with it,
   * in a list that names that project alone and no thread.
   */
  const readRepositories = () => tell(SHELL, undefined, ...[...projects.values()].map((one) => ({ kind: 'snapshot', resolvedRepositoryIdentityRoots: [one.workspaceRoot],
    snapshot: { schemaVersion: 2, snapshotSequence: sequence, archivedThreads: [], projects: [one], threads: [] } })));

  /** What the agent will do in the next turn of a thread. Until a test writes that down, it goes on working. */
  const scripts = new Map<string, AgentStep[]>();
  /** Lets an agent go on that asked something, by the ID of what it asked. An approval says what the person decided. */
  const goesOn = new Map<string, (decision?: string) => void>();
  /** A second after the last thing that happened in a thread. */
  const next = (held: Held) => new Date(1000 + Math.max(...[rowOf(held), ...held.messages].map((one) => Date.parse(one.updatedAt)))).toISOString();
  /** T3 tells who watches a thread what happened there. */
  function happened(held: Held, type: string, payload: Fields) {
    const threadId = held.told.id;
    tell(WATCH, threadId, complete(WATCH, { threadId, kind: 'event', event: { type, payload } }));
  }
  /** And the list, which tells of the newest turn, also while that waits for another. */
  function inList(held: Held, updatedAt: string, more: Fields = {}) {
    const [{ id, status, startedAt, completedAt }] = held.runs.slice(-1);
    const runs = held.runs.find((one) => isLive(one.status) && one.status !== 'queued');
    tell(SHELL, undefined, complete(SHELL, { kind: 'thread.updated', thread: { ...held.told, status, activeRunId: runs?.id ?? null, updatedAt,
      latestRunId: id, latestRunStartedAt: startedAt ?? null, latestRunCompletedAt: completedAt ?? null, ...more } }));
  }

  /** A message starts a turn, or waits for the one that runs. A person's brings a settled or snoozed thread back. An `agent`'s says who sent it. */
  function write({ threadId, messageId, text }: Fields, agent?: Fields) {
    const held = threads.get(threadId)!;
    const waits = isLive(rowOf(held).status);
    const at = next(held);
    const run = { id: `run:${messageId}`, userMessageId: messageId, requestedAt: at };
    happened(held, 'run.created', { ...run, status: waits ? 'queued' : state.preparesMs ? 'preparing' : 'starting' });
    happened(held, 'message.updated', { id: messageId, role: 'user', text, updatedAt: at, ...agent });
    inList(held, at, { lastError: null, latestUserMessageAt: at, ...(!agent && { latestUserAuthoredMessageAt: at, settledAt: null, settledOverride: null, snoozedUntil: null }) });
    if (waits) return;
    if (state.preparesMs) setTimeout(() => void work(held, run.id), state.preparesMs);
    else void work(held, run.id);
  }
  /** What T3 notes of a message that came through its command, or through the tool of an agent that works in the thread `from`. */
  const sentBy = (from?: string): Fields => ({ createdBy: 'agent', creationSource: 'mcp', ...(from && { senderThreadId: from }) });

  /** The agent works on a turn. Without a step that takes time, all of it has happened when this returns. */
  async function work(held: Held, id: string) {
    const startedAt = next(held);
    happened(held, 'run.updated', { id, status: 'running', startedAt });
    inList(held, startedAt);
    const steps = scripts.get(held.told.id)?.slice();
    if (!steps) return;
    scripts.delete(held.told.id);
    const messages: string[] = [];
    /** What the agent said is whole once it goes on, with other words or a tool, or the turn is over. T3 sends the one before that again. */
    const whole = (message: string | undefined) => {
      if (message) happened(held, 'message.updated', { id: message, streaming: false, updatedAt: next(held) });
    };
    let status = 'completed', lastError: string | null = null;
    for (let step = steps.shift(); step && status !== 'failed'; step = steps.shift()) {
      if ('wait' in step) await new Promise((resolve) => setTimeout(resolve, (step as { wait: number }).wait));
      else if ('fail' in step) {
        [status, lastError] = ['failed', step.fail];
        happened(held, 'turn-item.updated', { id: 'turn-item:error:' + id, threadId: held.told.id, runId: id, nodeId: 'root:' + id, type: 'error', status,
          title: 'Provider error', failure: { class: 'provider_error', message: lastError, code: null, retryable: false } });
      }
      else if ('show' in step) {
        const at = next(held);
        happened(held, 'turn-item.updated', { id: 'shown:' + at, threadId: held.told.id, runId: id, type: 'dynamic_tool',
          toolName: 't3-code.send_to_user', status, output: { sentMessage: step.show }, startedAt: at, completedAt: at, updatedAt: at });
      }
      else if ('command' in step) {
        const before = held.messages.findLast((one) => turnOf(one, held.runs) === id)!;
        if (before.streaming) whole(before.id);
        held.tools.set(before.id, (held.tools.get(before.id) ?? 0) + 1);
      }
      else if ('say' in step) {
        const [before, at] = [messages.at(-1), next(held)];
        messages.push(`${id}:${messages.length}`);
        whole(before);
        happened(held, 'message.updated', { id: messages.at(-1), role: 'assistant', text: step.say, streaming: true, createdAt: at, updatedAt: at });
        whole(before);
      } else if ('approve' in step) {
        const { command, then, otherwise } = step.approve;
        const request = { id: `approval:${id}`, kind: 'command', createdAt: next(held) };
        happened(held, 'runtime-request.updated', { ...request, status: 'pending' });
        happened(held, 'turn-item.updated', { id: `words:${id}`, type: 'approval_request', runId: id, requestId: request.id, requestKind: request.kind,
          title: null, prompt: command, status: 'waiting', options: [
            { decision: 'decline', label: 'Deny' }, { decision: 'acceptForSession', label: 'Always allow' }, { decision: 'accept', label: 'Allow once' }] });
        inList(held, request.createdAt, { pendingRuntimeRequest: request });
        const said = await new Promise<string | undefined>((resolve) => { goesOn.set(request.id, resolve); });
        steps.unshift(...(said?.startsWith('accept') ? then : otherwise));
      } else if ('tool' in step) {
        const at = next(held);
        const entry = { ...step.input, id: `card:${id}:${steps.length}`, type: 'secret_request', runId: id, title: step.input.label, status: 'waiting',
          secretStatus: 'pending', startedAt: at, completedAt: null, updatedAt: at };
        happened(held, 'turn-item.updated', entry);
        inList(held, at, { pendingRuntimeRequest: { id: entry.id, kind: 'user_input', createdAt: at, blocking: true, userOnly: true } });
        await new Promise<void>((resolve) => { goesOn.set(entry.id, () => resolve()); });
      } else {
        const { question, options, then } = step.ask;
        const request = { id: `question:${id}`, kind: 'user_input', createdAt: next(held) };
        happened(held, 'runtime-request.updated', { ...request, status: 'pending' });
        happened(held, 'turn-item.updated', { id: `words:${id}`, type: 'user_input_request', runId: id, requestId: request.id, status: 'waiting',
          questions: [{ id: 'answer', header: 'Question', question, options: options.map((label) => ({ label, description: label })) }] });
        inList(held, request.createdAt, { pendingRuntimeRequest: request });
        await new Promise<void>((resolve) => { goesOn.set(request.id, () => resolve()); });
        steps.unshift(...then);
      }
    }
    whole(messages.at(-1));
    const completedAt = next(held);
    happened(held, 'run.updated', { id, status, completedAt });
    inList(held, completedAt, { lastError });
    // T3 says that a second time once it has kept the state of the files, which can be after the next turn began.
    const waiting = held.runs.find((one) => one.status === 'queued');
    if (waiting) void work(held, waiting.id);
    happened(held, 'run.updated', { id });
    inList(held, next(held));
  }

  /**
   * A person answers what an agent asks. T3 keeps that with the question, with its words, and as a message of the person.
   * Of an approval it keeps what they decided, and says in its entry no more than that the agent went on or did not.
   */
  function respond({ threadId, requestId, answers, decision, feedback }: Fields) {
    const held = threads.get(threadId)!;
    const form = held.entries.find((one) => one.requestId === requestId);
    const resolvedAt = next(held);
    const text = answers ? form?.questions.map(({ id, question }: Fields) => `${question}\n${answers[id]}`).join('\n\n') : feedback;
    if (form && text) {
      happened(held, 'message.updated', { id: `${answers ? 'async-answer' : 'approval-feedback'}:${requestId}`, role: 'user', createdBy: 'user',
        creationSource: 'server', runId: form.runId, text, updatedAt: resolvedAt });
    }
    happened(held, 'runtime-request.updated', { id: requestId, status: 'resolved', resolvedAt, ...(answers ? { answers } : { decision, ...(feedback && { feedback }) }) });
    if (form) {
      happened(held, 'turn-item.updated', { id: form.id, status: decision && !decision.startsWith('accept') ? 'cancelled' : 'completed',
        ...(answers && { questionAnswer: { requestId, answers } }) });
    }
    inList(held, resolvedAt, { pendingRuntimeRequest: null, ...(form && text && { latestUserMessageAt: resolvedAt, latestUserAuthoredMessageAt: resolvedAt }) });
    goesOn.get(requestId)?.(decision);
  }

  /** A person gives what an agent asks for on T3's own card, or declines. T3 says which of the two it was, and nothing of what they gave. */
  function save({ threadId, turnItemId, answer }: Fields): object {
    // This refusal has a name and no words.
    const refused = (reason: string) => fail('SecretRequestError', { reason, message: undefined });
    const held = threads.get(threadId);
    if (!held) return refused('load_failed');
    const entry = held.entries.find(({ id, type }) => id === turnItemId && type === 'secret_request');
    if (!entry) return refused('not_found');
    if (entry.secretStatus !== 'pending') return refused('already_answered');
    const saved = answer.type === 'save';
    if (saved) {
      const { fields } = entry;
      const names = Object.keys(answer.values ?? {});
      const all = fields?.every(({ name, optional }: Fields) => optional || names.includes(name)) && names.every((name) => fields.some((one: Fields) => one.name === name));
      if (fields ? !names.length || !all : answer.secret === undefined) return refused('fields_mismatch');
    }
    const at = next(held);
    happened(held, 'turn-item.updated', { id: turnItemId, status: saved ? 'completed' : 'cancelled', secretStatus: saved ? 'saved' : 'declined', completedAt: at, updatedAt: at });
    inList(held, at, { pendingRuntimeRequest: null });
    goesOn.get(turnItemId)?.();
    return { _tag: 'Success' };
  }

  /** T3's answer to a request about its links, as the asking session may see them. */
  async function aboutLinks(tag: string, payload: { environmentId?: string }, asking: Session): Promise<object> {
    if (tag === 'peerLinks.names') return success({ links: links.map(({ environmentId, label }) => ({ environmentId, label })) });
    if (tag === 'peerLinks.list') return success({ links: links.map(wire) });
    const wanted = payload.environmentId ?? '';
    state.pairClientAsked.push(wanted);
    if (state.linksOff) return failure('disabled');
    const link = links.find((l) => l.environmentId === wanted);
    if (!link) return failure('unknown_link');
    if (link.status === 'expired') return failure('expired');
    const { environmentId, label, urls } = link;
    const unsupported = (reason: string) => success({ type: 'unsupported', environmentId, label, urls, reason });
    if (link.access !== 'full-access') return unsupported('link_access');
    if (!link.peer?.up()) {
      await new Promise((resolve) => setTimeout(resolve, state.unreachableMs));
      return unsupported('unreachable');
    }
    if (link.refuses) return unsupported(link.refuses);
    const credential = link.peer.makeCode(asking.scopes.filter((scope) => T3_SCOPES.includes(scope)),
      `${asking.client.label?.slice(0, 80) ?? 'T3 Code client'} · via ${state.label}`);
    return success({ type: 'credential', environmentId, label, urls, credential, expiresAt: new Date(Date.now() + 180_000).toISOString() });
  }

  /**
   * One step of a thread: what the agent asks, or a message with who sent it. T3 answers null for a step or a thread that
   * is not there, and until the message's turn begins.
   */
  function step({ threadId, itemId }: Fields): Fields {
    const held = threads.get(threadId);
    const form = held?.entries.find(({ id }) => id === itemId);
    if (form) return { item: form };
    const spoken = held && thingsOf(held).find((one) => one.item.type === 'assistant_message' && itemId === `turn-item:message:${encodeURIComponent(one.item.messageId)}`);
    if (spoken) return { item: spoken.item };
    const message = held?.messages.find((one) => one.role === 'user' && itemId === `turn-item:message:${encodeURIComponent(one.id)}`);
    const itsRun = held?.runs.find((one) => one.userMessageId === message?.id);
    if (!held || !message || ['queued', 'preparing'].includes(itsRun?.status)) return { item: null };
    const { id: messageId, ...rest } = written(threadId, message, turnsOf(held));
    const item = { ...rest, id: itemId, type: 'user_message', status: 'completed', messageId };
    fits(messageStep, { item }, 'a step');
    return { item };
  }

  /** Every place of some words in what was said, the oldest first, with the entries around the one that is asked for. T3 goes round at both ends. */
  function search({ threadId, query, index = 0, start }: Fields): Fields {
    let totalMatches = 0;
    const all = thingsOf(threads.get(threadId)!).flatMap(({ item }) => {
      const count = item.messageId ? item.text.toLowerCase().split(query.toLowerCase()).length - 1 : 0;
      totalMatches += count;
      return count ? [{ entryId: item.messageId, runId: item.runId, startIndex: totalMatches - count, count }] : [];
    });
    const activeIndex = all.find((one) => one.entryId === start?.entryId)?.startIndex ?? Math.min(index, Math.max(totalMatches - 1, 0));
    const active = all.findLastIndex((one) => one.startIndex <= activeIndex);
    const navigation = all.length <= 17 ? all : Array.from({ length: 17 }, (_, at) => all[(active - 8 + at + all.length) % all.length]);
    return { complete: true, snapshotSequence: sequence, totalMatches, activeIndex, navigation,
      match: all[active] ? { entryId: all[active].entryId, runId: all[active].runId, occurrence: activeIndex - all[active].startIndex } : null };
  }

  /** What each command was answered. T3 takes a command's ID once. */
  const taken = new Map<string, number>();
  /** The answer to a command, which is always somebody's message or answer to a question here. */
  function take(command: Fields): object {
    const refused = (message: string) => fail('OrchestrationV2DispatchCommandError', { message });
    const before = taken.get(command.commandId);
    if (before !== undefined) return success({ sequence: before });
    const answers = command.type === RESPOND;
    if (!answers && command.text.length > 120_000) return refused('A message can have at most 120,000 characters.');
    const { threadId, requestId } = command;
    const held = threads.get(threadId);
    if (!held) return refused(`No orchestration projection exists for thread ${threadId}.`);
    if (held.place !== 'list') return refused(`Thread ${threadId} is ${held.place}.`);
    if (answers) {
      const request = held.requests.find(({ id }) => id === requestId);
      if (!request) return refused(`Runtime request ${requestId} was not found.`);
      const { status, responseCapability } = requested(request);
      if (status !== 'pending') return refused(`Runtime request ${requestId} is ${status}.`);
      if (responseCapability.type === 'not_resumable') return refused(responseCapability.reason);
      if (command.feedback !== undefined && !(responseCapability.supportsFeedback && command.decision === 'decline' && command.feedback.trim())) {
        return refused('Feedback requires a live approval that supports it and a decline decision.');
      }
      const form = held.entries.find((one) => one.requestId === requestId);
      const other = form?.questions && Object.keys(command.answers).find((id) => !form.questions.some((one: Fields) => one.id === id));
      if (other) return refused(`No question has the id "${other}". Key each answer by a question id.`);
    }
    state.sent.push(command);
    if (answers) respond(command);
    else write(command);
    taken.set(command.commandId, ++sequence);
    return success({ sequence });
  }

  /** The thread that each start made. T3 takes the ID of one once too, and names that thread again. With another thread's ID beside it, it refuses. */
  const started = new Map<string, string>();
  function launch(command: Fields, losesWords: boolean): object {
    const { commandId, projectId, threadId, title, modelSelection, runtimeMode, interactionMode, workspaceStrategy: place, initialMessage } = command;
    const refused = (message: string) => fail('OrchestrationV2ThreadLaunchError', { commandId, projectId, message });
    const made = (id: string, resumed: boolean) => success({ threadId: id, projection: read(id), resumed });
    const before = started.get(commandId);
    if (before && before !== threadId) return refused('Failed to launch thread');
    if (before) {
      if (!threads.get(before)!.messages.length) write({ ...initialMessage, threadId });
      return made(before, true);
    }
    const project = projects.get(projectId);
    if (!project || threads.has(threadId)) return refused('Failed to launch thread');
    const { instanceId } = modelSelection;
    if (!state.plans.some((one) => one.instanceId === instanceId && one.enabled !== false)) {
      return refused(`Provider instance "${instanceId}" is disabled for project ${projectId}.`);
    }
    const own = place.type === 'worktree';
    if (own) {
      const [{ branches }, { baseRef, branch }, where] = [state, place, `project "${project.title}"`];
      if (branches.length && baseRef !== 'HEAD' && !branches.includes(baseRef)) {
        return refused(`Base ref "${baseRef}" does not resolve to a commit in ${where} (${project.workspaceRoot}).`);
      }
      if (branches.includes(branch)) return refused(`Branch "${branch}" already exists in ${where}.`);
      const beside = branches.find((one) => branch?.startsWith(`${one}/`) || one.startsWith(`${branch}/`));
      if (beside) return refused(`Branch "${branch}" cannot be created in ${where}: branch "${beside}" exists.`);
    }
    started.set(commandId, threadId);
    state.started.push(command);
    const id = threadId.slice(0, 8);
    hold({ id: threadId, title, projectId, providerInstanceId: modelSelection.instanceId, modelSelection, runtimeMode, interactionMode, status: 'idle',
      updatedAt: date, branch: own ? place.branch ?? `t3code/${id}` : null, worktreePath: own ? `/work/worktrees/${id}` : null });
    if (losesWords) tell(SHELL, undefined, complete(SHELL, { kind: 'thread.updated', thread: threads.get(threadId)!.told }));
    else write({ ...initialMessage, threadId });
    return made(threadId, false);
  }

  const ws = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, raw, head) => {
    // Node leaves this socket to us. A client that is gone before it reads a refusal must not end the tests.
    raw.on('error', () => undefined);
    if (state.hangsUp) return raw.destroy();
    const url = new URL(req.url!, 'http://localhost');
    const refuse = (status: string, body: object) => raw.end(
      `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify(body)}`);
    if (url.pathname !== '/ws') return refuse('404 Not Found', { _tag: 'NotFound' });
    if (url.searchParams.get('orchestrationProtocol') !== '2') {
      return refuse('426 Upgrade Required', { code: 'orchestration_protocol_incompatible', orchestrationProtocolVersion: 2 });
    }
    const ticket = tickets.get(url.searchParams.get('wsTicket')!);
    // A ticket from before its session ended opens nothing.
    const opens = ticket && ticket.until > Date.now() && !state.reject && sessionOf(ticket.asking.token);
    if (!opens) return refuse('401 Unauthorized', invalid('invalid_credential'));
    ws.handleUpgrade(req, raw, head, (client) => connected(client, ticket.asking));
  });

  function connected(client: WebSocket, asking: Session) {
    state.sockets++;
    const streams = new Map<string, Stream>();
    lines.set(client, { asking, streams });
    // A timer can end a moment early, and it cannot wait for a whole month. No test lasts as long as it can.
    const over = setTimeout(hangUp, Math.min(asking.expiresAt - Date.now() + 10, 2 ** 31 - 1));
    client.on('close', () => { clearTimeout(over); lines.delete(client); });
    client.on('message', (raw) => {
      let frame: Fields;
      try { frame = JSON.parse(raw.toString()); } catch { return client.send(JSON.stringify({ _tag: 'Defect', defect: 'Not JSON' })); }
      const exit = (exit: object, requestId = frame.id) => {
        const send = () => client.send(JSON.stringify({ _tag: 'Exit', requestId, exit }));
        const gate = state.gates[frame.tag];
        return gate ? void gate.then(send) : send();
      };
      if (frame._tag === 'Ack') {
        state.acks++;
        const stream = streams.get(frame.requestId);
        if (!stream) return;
        stream.ahead--;
        const next = stream.held.shift();
        if (next) chunk(client, frame.requestId, stream, next);
        return;
      }
      if (frame._tag === 'Interrupt') {
        streams.delete(frame.requestId);
        return exit({ _tag: 'Failure', cause: [{ _tag: 'Interrupt' }] }, frame.requestId);
      }
      if (frame._tag === 'Ping') {
        state.pings++;
        if (state.answerHeartbeat) client.send(JSON.stringify({ _tag: 'Pong' }));
        return;
      }
      if (frame._tag !== 'Request') return;
      const { tag, payload } = frame;
      state.calls.push(tag);
      if (!knows(tag)) return exit(die('Unknown request tag: ' + tag));
      for (const field of { [THREAD]: ['threadId'], [WATCH]: ['threadId'], [ENTRY]: ['threadId', 'itemId'], [SEARCH]: ['threadId', 'query'], [FOLDER]: ['cwd'],
        [COMMAND]: ['commandId', 'threadId', ...(payload.type === RESPOND ? ['requestId'] : ['messageId', 'text'])], [SECRET]: ['threadId', 'turnItemId'],
        [LAUNCH]: ['commandId', 'projectId', 'title', 'runtimeMode', 'interactionMode'], 'peerLinks.pairClient': ['environmentId'] }[tag as string] ?? []) {
        if (typeof payload[field] === 'string') continue;
        return exit(die(`${field in payload ? `Expected string, got ${payload[field]}` : 'Missing key'}\n  at ["${field}"]`));
      }
      const requiredScope = SCOPE_FOR[tag];
      const mayAsk = () => asking.scopes.includes(requiredScope);
      const notAllowed = () => fail('EnvironmentAuthorizationError', { requiredScope });
      if (!mayAsk()) return exit(notAllowed());
      if (tag.startsWith('peerLinks.')) {
        const answer = async () => exit(mayAsk() ? await aboutLinks(tag, payload, asking) : notAllowed());
        // A held answer goes out with the links T3 had when the read came in, and only to a session that may still ask.
        if (!state.linksGate) return void answer();
        const gate = state.linksGate;
        const asked = state.links;
        state.linksGate = null;
        void gate.then(async () => {
          const now = state.links;
          state.links = asked;
          const sent = answer();
          state.links = now;
          await sent;
        });
        return;
      }
      const plans = () => state.plans.map((one) => ({ ...one, token: secrets[0] }));
      const config = { environment: describe(), providers: plans(), settings: state.settings, directEndpoints: state.endpoints };
      if (tag === 'server.getConfig') return exit(success(config));
      if (tag === REFRESH) {
        state.plans = state.plans.map((one) => (one.instanceId === payload.instanceId ? { ...one, ...state.program } : one));
        tell(SETTINGS, undefined, { type: 'providerStatuses', payload: { providers: plans() } });
        return exit(success({ providers: plans() }));
      }
      if (tag === FOLDER) {
        const known = [...projects.values()].some((one) => one.workspaceRoot === payload.cwd);
        return exit(success({ isRepo: known, refName: (known && state.branches[0]) || null }));
      }
      if (tag === ENTRY && state.failSteps) {
        state.failSteps--;
        return exit(fail('OrchestrationV2GetThreadProjectionError', { threadId: payload.threadId, message: 'Failed to load turn item' }));
      }
      if (tag === ENTRY) {
        const found = success(step(payload));
        return state.afterStep?.() === false ? undefined : exit(found);
      }
      if (tag === COMMAND || tag === LAUNCH) {
        const { loses } = state;
        state.loses = null;
        const answer = loses !== 'command' && (tag === LAUNCH ? launch(payload, loses === 'words') : take(payload));
        if (loses === 'reason' || loses === 'words') return exit(fail('OrchestrationV2ThreadLaunchError', { message: 'Failed to launch thread' }));
        return answer && !loses ? exit(answer) : client.terminate();
      }
      if (tag === SECRET) return exit(save(payload));
      const { threadId } = payload;
      if (threadId && !['list', 'archived'].includes(threads.get(threadId)?.place ?? '')) {
        return exit(fail('OrchestrationV2GetThreadProjectionError', { threadId }));
      }
      if (tag === THREAD) {
        state.reads++;
        state.beforeRead?.();
        return exit(success(read(threadId, payload.fields, false, payload.acceptPrunedOffWindowMessages !== true)));
      }
      if (tag === SEARCH) return exit(success(search(payload)));
      const stream: Stream = { tag, threadId, ahead: 0, held: [], options: payload, told: new Set() };
      streams.set(frame.id, stream);
      const first = (value: Fields) => chunk(client, frame.id, stream, [value]);
      if (tag === SETTINGS) return first({ type: 'snapshot', config });
      if (tag === CLIENTS) {
        const clientSessions = live().map(({ sessionId, scopes, client }) => ({ sessionId, scopes, client }));
        return first({ version: 1, revision: 1, type: 'snapshot', payload: { pairingLinks: [], clientSessions } });
      }
      if (tag === WATCH) {
        return first({ kind: 'snapshot', snapshotSequence: sequence, projection: read(threadId, undefined, true), historyCursor: null,
          hasMoreHistory: false, latestLocalTurnOrdinal: null });
      }
      socket = client;
      const send = () => { first(forList(stream, list(payload))); readRepositories(); };
      if (state.shellGate) void state.shellGate.then(send);
      else if (state.shellDelayMs) setTimeout(send, state.shellDelayMs);
      else send();
    });
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  /** Stops this T3: its port no longer answers. */
  const close = async () => {
    up = false;
    for (const client of ws.clients) client.terminate();
    ws.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(close);
  return {
    id, state, port, origin: 'http://127.0.0.1:' + port, update, close, makeCode, secrets, up: () => up, drop: () => socket.terminate(),
    readRepositories,
    /** Writes down what the agent will do in the next turn of a thread. After that the turn is over. */
    script(threadId: string, steps: AgentStep[]) { scripts.set(threadId, steps); },
    /**
     * Opens a thread whose agent does these steps, and names it. T3's own command does that, or the tool of an agent
     * that works in the thread `from`. Its title is its first message.
     */
    open(title: string, steps: AgentStep[], from?: string): string {
      const id = `mcp:${randomUUID()}`;
      scripts.set(id, steps);
      hold({ ...row, id, title, status: 'idle', latestVisibleMessage: null, createdBy: 'agent', creationSource: 'mcp' });
      write({ threadId: id, messageId: id, text: title }, sentBy(from));
      return id;
    },
    /** A person writes in a thread, in T3 itself. */
    write(threadId: string, text: string) { write({ threadId, messageId: randomUUID(), text }); },
    /** The agent of the thread `from` writes in another one. Returns the name of its message, after which the turn is named too. */
    send(threadId: string, text: string, from: string): string {
      const messageId = randomUUID();
      write({ threadId, messageId, text }, sentBy(from));
      return messageId;
    },
    /** A person answers the question that a thread waits on, in T3 itself. */
    answer(threadId: string, text: string) {
      const { id: requestId } = threads.get(threadId)!.requests.find(({ status }) => status === 'pending')!;
      respond({ threadId, requestId, answers: { answer: text } });
    },
    /** A person changes something in T3's settings. */
    set(change: Fields) {
      const told = complete(SETTINGS, { type: 'settingsUpdated', payload: { settings: change } });
      settingsItem(told);
      tell(SETTINGS, undefined, told);
    },
    /** Adds a project, or changes one. Who has the list open is told, as in T3. */
    project(fields: Fields) {
      const told = complete(SHELL, { kind: 'project.updated', project: fields });
      listItem(told);
      tell(SHELL, undefined, told);
    },
    /** A person goes back in a thread to before its last turns. T3 ends all of them at that moment. */
    goBack(threadId: string, turns: number) {
      const held = threads.get(threadId)!;
      const completedAt = next(held);
      for (const { id } of held.runs.filter(({ status }) => status !== UNDONE).slice(-turns)) {
        happened(held, 'run.updated', { id, status: UNDONE, completedAt });
      }
      inList(held, completedAt);
    },
    /** Adds a thread to the list, before anybody asks for that. */
    add(fields: Fields) { hold({ ...row, latestVisibleMessage: null, settledOverride: fields.settledAt ? 'settled' : null, ...fields }); },
    /** Adds a thread that is no longer in the list. */
    putAway(threadId: string, place: 'archived' | 'deleted') {
      threads.set(threadId, { ...isNew(threadId), place, told: { ...row, id: threadId, [place === 'archived' ? 'archivedAt' : 'deletedAt']: date } });
    },
    /** A new pairing code, as a person makes one in T3. */
    get code() { return makeCode(); },
    /** The session this T3 gave last. Before any, one it already knows. */
    get auth() { return sessions[sessions.length - 1]; },
    /** One more session of this T3, such as that of a route paired on its own. */
    signIn(scopes: string[], seconds?: number) {
      const given = session(scopes, seconds);
      sessions.unshift(given);
      secrets.push(given.token);
      return given;
    },
    /** Ends every session, as removing the clients in T3 does, or the one a person revokes there. */
    endSessions(one?: Pick<Session, 'token'>) {
      sessions.splice(0, sessions.length, ...(one ? sessions.filter((s) => s.token !== one.token) : [session()]));
      hangUp();
    },
    /** Links to another stand-in at these addresses, with full access unless a test says otherwise. */
    linkTo(peer: Peer, urls: string[], more: Partial<Link> = {}) {
      state.links = [...links, { environmentId: peer.id, label: peer.state.label, status: 'reachable', access: 'full-access',
        linkedAt: date, expiresAt: '2027-01-01T00:00:00.000Z', lastReachedAt: date, lastError: null, urls, peer, ...more }];
    },
    /** Shares T3's data with the `t3` command that `installCommand` writes. */
    useData(folder: string) {
      data = folder;
      mkdirSync(folder, { recursive: true });
      saveLinks();
      const watcher = watch(folder, hangUp);
      cleanup.push(() => watcher.close());
    },
    /** Whether a session still works. */
    knows: (given: Pick<Session, 'token'>) => live().some((s) => s.token === given.token),
    /** The permissions of each session the command made that nobody ended. */
    openSessions: () => (data && existsSync(data) ? readdirSync(data) : []).filter((name) => name.startsWith('session-'))
      .map((name) => readFileSync(path.join(data!, name), 'utf8').trim().split(' ').filter(Boolean)).filter((scopes) => scopes.length),
  };
}

/**
 * Writes a `t3` command for a stand-in's T3 at `file`. It makes codes, makes and ends sessions and
 * lists the linked machines, in the words and shapes of the real one, and notes how it was called.
 * It uses the shell's own commands alone, for a computer with nothing else on its PATH.
 */
export function installCommand(host: StandIn, file: string, args: string) {
  const data = path.join(path.dirname(args), 't3-stand-in');
  host.useData(data);
  writeFileSync(file, `#!/bin/sh
printf '%s\\n' "$@" >> '${args}'
did="$1 $2 $3"; ended="$4"; scopes=; json=; label=
while [ $# -gt 0 ]; do
  case "$1" in --scope) scopes="$scopes $2"; json="$json,\\"$2\\"" ;; --label) label="$2" ;; esac
  shift
done
case "$did" in
  'auth pairing create')
    printf '%s' "$label" > '${data}'/label-$$; printf '%s' "$scopes" > '${data}'/code-$$
    printf '{"id":"link-%s","credential":"code-%s","label":"%s"}' $$ $$ "$label" ;;
  'auth session issue')
    printf '%s' "$label" > '${data}'/label-$$; printf '%s' "$scopes" > '${data}'/session-$$
    printf '{"sessionId":"cli-%s","token":"cli-token-%s","method":"bearer-access-token","scopes":[%s],' $$ $$ "\${json#,}"
    printf '"subject":"cli-issued-session","client":{"label":"%s","deviceType":"bot"},"expiresAt":"2099-01-01T00:00:00.000Z"}' "$label" ;;
  'auth session revoke')
    case "$ended" in cli-*) : > '${data}'/session-"\${ended#cli-}" ;; *) : > '${data}'/ended-"$ended" ;; esac
    printf 'Revoked session %s.\n' "$ended" ;;
  'environment list --json') IFS= read -r links < '${data}'/links; printf '%s' "$links" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
}

/**
 * A history reader that reads T3's tables and finds no rows: it answers the server's check with the
 * check's row, and any other query as the real reader answers an empty one.
 */
export const WORKING_READER = `#!/bin/sh
for last; do :; done
case "$last" in
  *"'ok' AS reader"*) printf '[{"reader":"ok","threads":0,"messages":0,"runs":0,"json":1}]' ;;
  *) printf '[]'; exit 1 ;;
esac
`;

/**
 * The networks between machines: each address leads to a stand-in, in place of DNS, Tailscale and
 * T3's relay, and no test reaches past them. An address that nothing was set for refuses. One that is
 * shut holds everything back and says nothing, as a route that is cut does.
 */
export function networks(cleanup: (() => void | Promise<void>)[]) {
  const doors = new Map<string, { port: number; held: (() => void)[] | null; tried: number }>();
  const usual = address.socketOptions;
  vi.spyOn(address, 'socketOptions').mockImplementation((to) => {
    if (to.kind === 'local') return usual(to);
    const door = doors.get(to.origin);
    if (door) door.tried++;
    return { ...usual({ ...to, insecure: true }), createConnection: () => connect(door?.port ?? 1, '127.0.0.1') };
  });
  return {
    /** Lets an address lead to a stand-in, or to another one than before. */
    async lead(origin: string, host: { port: number }) {
      const door = { port: 0, held: null as (() => void)[] | null, tried: 0 };
      const open = new Set<Socket>();
      const pass = (news: () => void) => { if (door.held) door.held.push(news); else news(); };
      const server = createTcpServer((near) => {
        const far = connect(host.port, '127.0.0.1');
        for (const [from, to] of [[near, far], [far, near]]) {
          open.add(from);
          from.on('data', (bytes) => pass(() => { to.write(bytes); }));
          from.on('error', () => undefined);
          from.on('close', () => { open.delete(from); pass(() => { to.destroy(); }); });
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      door.port = (server.address() as AddressInfo).port;
      doors.set(origin, door);
      cleanup.push(async () => {
        for (const one of open) one.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
    },
    shut(origin: string) { doors.get(origin)!.held ??= []; },
    open(origin: string) {
      const door = doors.get(origin)!;
      const news = door.held ?? [];
      door.held = null;
      for (const one of news) one();
    },
    /** How often a connection to the address was asked for. */
    tried: (origin: string) => doors.get(origin)?.tried ?? 0,
  };
}
