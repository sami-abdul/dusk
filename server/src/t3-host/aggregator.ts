import { READER_BOUNDS, localHistoryState, type LocalHistoryState } from '../adapters/t3-history.js';
import { classifyWorkspace } from '../config.js';
import type { ActiveRunInfo, DashboardSnapshot, InboxCard, RuntimeConfig, Workstream } from '../types.js';
import { filterCardsForView, filterItemsByVisibleWorkspaces, isHostAlert, isWorkspaceHidden } from '../contexts/service.js';
import type { T3HostAdapter } from './adapter.js';
import type { EnvironmentSource, HostStatus, ScanMachineState } from '@dusk/shared/types';
import {
  anchorOf, closureOf, emptyEvidence, failedRunOf, isPlaceholder, latestClosing, laterHuman, markOf, newestOf, noteHuman,
  noteMessage, noteWindow, onRun, openClosingAsk, replyCovers, resolveRun, sameFailure, sameMomentBefore, stands, time,
  LEFT_LIST, NOT_PENDING,
  type AskContent, type AskInput, type Closure, type EnvironmentAskStore, type MessageMark, type RunRef, type RunStart,
  type StoredAsk, type ThreadEvidence,
} from './asks.js';
import type { Provider, Run, ShellThread, StreamEvent } from './types.js';

type Pending = NonNullable<ShellThread['pendingRuntimeRequest']>;
type Thread = {
  row: ShellThread;
  /** Pending runtime requests. */
  requests: Map<string, Pending>;
  /** The pending set is T3's whole list, not one request the thread list named. */
  requestsKnown: boolean;
  /** Requests T3 reported as no longer pending. */
  finished: Set<string>;
  queue: Set<string>;
  evidence: ThreadEvidence;
  /** When each run T3 has listed started, by run ID. */
  runStarts: Map<string, string>;
  /**
   * T3's number of the last message in which the thread itself spoke of its latest run, and of its
   * requests. T3 sends a row of its list a moment later, so one with a lower number is older news of both.
   */
  said: { run: number; requests: number };
};
/** How many runs' start times a thread keeps: the ones that started last, and always its latest and active runs. */
const RUN_LIMIT = 100;

/**
 * Notes when runs started. T3 may list runs newest first or oldest first, so the ones dropped past
 * the limit are those that started earliest, never the order they came in, and never the run the
 * thread list names as its latest or active one.
 */
function noteRuns(state: Pick<Thread, 'runStarts' | 'row'>, runs: readonly { id?: string | null; startedAt?: string | null }[]) {
  for (const run of runs) if (run.id && run.startedAt) state.runStarts.set(run.id, run.startedAt);
  const extra = state.runStarts.size - RUN_LIMIT;
  if (extra <= 0) return;
  const kept = new Set([state.row.latestRunId, state.row.activeRunId].filter(Boolean));
  const earliest = [...state.runStarts].filter(([id]) => !kept.has(id))
    .sort(([, a], [, b]) => (time(a) === time(b) ? 0 : time(a) < time(b) ? -1 : 1));
  for (const [id] of earliest.slice(0, extra)) state.runStarts.delete(id);
}

const runList = (state: Thread): RunStart[] => [...state.runStarts].map(([id, startedAt]) => ({ id, startedAt }));

/**
 * The thread's latest run as the thread list names it, by its ID, its start or both, with the half
 * it leaves out taken from T3's run lists. A report written before that run started is never its own.
 */
function latestRun(state: Thread): RunRef {
  const { row } = state;
  return resolveRun({ id: row.latestRunId || null, startedAt: row.latestRunStartedAt || null }, runList(state));
}
/** What a thread shows as. `open` are the asks it waits on. */
function statusOf({ row, queue }: Thread, open: readonly StoredAsk[]): Workstream['status'] {
  if (open.length) return 'needs_you';
  if ((row.activeRunId && active.has(row.status)) || queue.size || row.status === 'queued') return 'running';
  return row.status === 'failed' ? 'failed' : 'idle';
}
type Host = { adapter: T3HostAdapter; threads: Map<string, Thread>; providers: Provider[] };
/** A machine's thread, for a page that only links to it. */
export type LiveThread = Pick<Workstream, 'threadId' | 'title' | 'workspace' | 'status' | 'threadLink' | 'lastActivityAt'> & {
  nativeThreadId: string;
  /** The machine's name while it is not connected: what is known of its threads can be old. */
  offline: string | null;
  /** This device's own T3, whose threads the store also lists when something reads its history. */
  isThisDevice: boolean;
};
/** One machine's threads, as setup's import preview reads them. */
export interface MachineThreadList {
  environmentId: string;
  label: string;
  /** How far its list is. Only with `read` does an empty list mean that it has no threads. */
  state: ScanMachineState;
  /** This device's own T3, whose threads the history reader also reads. */
  thisDevice?: boolean;
  threads: { id: string; title: string }[];
}
const LIST_STATE: Record<HostStatus, ScanMachineState> = {
  online: 'read', connecting: 'sending', degraded: 'offline', compatibility: 'offline', sign_in: 'signed_out', disabled: 'off',
};
/** How far a machine's list is. While another route to it is still being tried, one that refused its session says nothing yet. */
export function listState({ host, status }: T3HostAdapter): ScanMachineState {
  const trying = status === 'sign_in' && host.routes.some((r) => r.health === 'unknown' || r.health === 'healthy');
  return trying ? 'sending' : LIST_STATE[status];
}
const active = new Set(['running', 'starting', 'preparing', 'waiting']);
const link = (env: string, id: string) => 't3-thread://v2/' + env + '/' + id;
// A dashboard key cannot pass the local CLI's thread ID validator, even for an identical T3 ID.
export const scoped = (env: string, id: string) => '@' + env + '/' + id;

/** Puts in a thread's row what the thread itself says of its run, before T3's list does. */
function setRun(row: ShellThread, run: Run) {
  row.latestRunStartedAt = run.startedAt ?? (row.activeRunId === run.id || row.latestRunId === run.id ? row.latestRunStartedAt : null);
  row.status = run.status;
  row.activeRunId = active.has(run.status) ? run.id : null;
  row.latestRunId = run.id;
  row.latestRunCompletedAt = run.completedAt;
}

/** What a thread's row says of its latest run. */
const runOf = ({ status, activeRunId, latestRunId, latestRunStartedAt, latestRunCompletedAt }: ShellThread) =>
  ({ status, activeRunId, latestRunId, latestRunStartedAt, latestRunCompletedAt });

/**
 * A thread as a row of T3's list leaves it. `sequence` is T3's number of a single row. A full list, which
 * starts every connection, comes without one and is the newest word on everything.
 */
function thread(listed: ShellThread, existing?: Thread, sequence = Infinity): Thread {
  const said = sequence < Infinity && existing ? existing.said : { run: -Infinity, requests: -Infinity };
  const row = existing && sequence < said.run ? { ...listed, ...runOf(existing.row) } : listed;
  // A request T3 said is no longer pending does not come back with a row from before that.
  const named = row.pendingRuntimeRequest;
  const pending = named && !existing?.finished.has(named.id) ? named : null;
  // The thread list names one pending request at most. Without one, T3 says none is pending, unless the
  // thread itself has spoken of its requests since. A row that still names a finished one is older
  // news too, also from a T3 that sends no numbers.
  const older = sequence < said.requests || Boolean(named && !pending);
  const requests = pending || older ? new Map(existing?.requests) : new Map<string, Pending>();
  const requestsKnown = pending || older ? Boolean(existing?.requestsKnown && (!pending || requests.has(pending.id))) : true;
  if (pending) requests.set(pending.id, pending);
  const evidence = existing?.evidence ?? emptyEvidence();
  if (row.latestVisibleMessage) noteMessage(evidence, row.latestVisibleMessage);
  noteHuman(evidence, row.latestUserAuthoredMessageAt);
  const latestVisibleMessage = row.latestVisibleMessage ?? existing?.row.latestVisibleMessage;
  const state: Thread = {
    row: { ...row, latestVisibleMessage }, requests, requestsKnown, finished: existing?.finished ?? new Set(),
    queue: existing?.queue ?? new Set<string>(), evidence, runStarts: existing?.runStarts ?? new Map(), said,
  };
  noteRuns(state, [{ id: row.latestRunId, startedAt: row.latestRunStartedAt }]);
  return state;
}

/**
 * Applies one event. Returns the threads whose asks need another look, whether the event was a full
 * read from T3 at least as new as everything already known about the thread, and for a read, its
 * messages in T3's own order, before any were dropped to the size limit.
 */
function reduce(host: Host, event: StreamEvent): { ids: string[]; fresh: boolean; window?: MessageMark[] } {
  const touched = (ids: string[]) => ({ ids, fresh: false });
  if (event.type === 'catalog') { host.providers = event.providers; return touched([]); }
  if (event.type === 'snapshot') {
    // A thread listed in a row that could not be read stays as it was.
    const unread = new Set(event.unread);
    const kept = [...host.threads].filter(([id]) => unread.has(id));
    host.threads = new Map([...kept, ...event.threads.map((row) => [row.id, thread(row, host.threads.get(row.id))] as const)]);
    return touched(event.threads.map((row) => row.id));
  }
  if (event.type === 'thread.removed') { host.threads.delete(event.threadId); return touched([event.threadId]); }
  if (event.type === 'thread.updated') {
    host.threads.set(event.thread.id, thread(event.thread, host.threads.get(event.thread.id), event.sequence));
    return touched([event.thread.id]);
  }
  const state = host.threads.get(event.threadId);
  if (!state) return touched([]);
  const { row, queue, said } = state;
  if (event.type === 'projection') {
    const { projection } = event;
    said.requests = event.sequence ?? said.requests;
    const end = newestOf(projection.messages);
    // A read T3 answered before later news reached this inbox only adds to what is known: it never
    // drops a request, a queued run or a message that arrived since.
    const late = end < Math.max(newestOf(state.evidence.marks), time(row.latestVisibleMessage?.updatedAt));
    if (!late) {
      const listed = new Set(projection.runtimeRequests.map((r) => r.id));
      // A request raised after the newest message the read holds is newer than the read.
      state.requests = new Map([...state.requests].filter(([id, r]) => !listed.has(id) && time(r.createdAt) > end));
      state.requestsKnown = true;
      state.queue = new Set(projection.runs.filter((r) => r.status === 'queued').map((r) => r.id));
      // The run the row calls active has ended, which T3 may have said in a row that could not be read.
      const ended = projection.runs.find((r) => r.id === row.activeRunId && r.status !== 'queued' && !active.has(r.status));
      if (ended) {
        // Its latest run is the one that is active now, or else the one that started last.
        const began = (r: Run) => (active.has(r.status) ? Infinity : r.status === 'queued' ? -Infinity : time(r.startedAt));
        const latest = projection.runs.reduce((a, b) => (began(b) > began(a) ? b : a), ended);
        setRun(row, latest);
        // Only T3's list says whether a run that began since counts as the latest, so its next row does.
        if (latest === ended) said.run = event.sequence ?? said.run;
      }
    }
    for (const request of projection.runtimeRequests) {
      if (request.status !== 'pending') {
        state.requests.delete(request.id);
        state.finished.add(request.id);
      } else if (!state.finished.has(request.id)) {
        state.requests.set(request.id, request);
      }
    }
    // When a run started does not change, so even a late read says it.
    noteRuns(state, projection.runs);
    noteWindow(state.evidence, projection.messages);
    const latest = projection.messages.at(-1);
    if (latest && latest.updatedAt >= (row.latestVisibleMessage?.updatedAt ?? '')) row.latestVisibleMessage = latest;
    return { ids: [event.threadId], fresh: !late && projection.messages.length > 0, window: projection.messages.map(markOf) };
  } else if (event.type === 'runtime-request.updated') {
    said.requests = event.sequence ?? said.requests;
    if (event.request.status === 'pending') state.requests.set(event.request.id, event.request);
    else {
      state.requests.delete(event.request.id);
      state.finished.add(event.request.id);
    }
  } else if (event.type === 'message.updated') {
    noteMessage(state.evidence, event.message);
    if (event.message.updatedAt >= (row.latestVisibleMessage?.updatedAt ?? '')) {
      row.latestVisibleMessage = event.message;
      row.updatedAt = event.message.updatedAt;
    }
  } else if (event.type === 'queue.updated') {
    queue.add(event.run.id);
    noteRuns(state, [event.run]);
  } else {
    queue.delete(event.run.id);
    if (active.has(event.run.status) || row.activeRunId === event.run.id) {
      setRun(row, event.run);
      said.run = event.sequence ?? said.run;
    }
    // Only once the row names its active run, so a full cache never drops that run's start.
    noteRuns(state, [event.run]);
  }
  return touched([event.threadId]);
}

/** The card's `metadata.environment`, as the shared `EnvironmentSource` describes it. */
function tags(adapter: T3HostAdapter): Omit<EnvironmentSource, 'threadId' | 'request' | 'signIn' | 'askId' | 'runId'> {
  const { host, status } = adapter;
  return { environmentId: host.id, environmentName: host.name, environmentKind: host.kind,
    activeRoute: host.activeRoute, stale: status !== 'online' && status !== 'compatibility', linkOut: host.linkOut };
}

/** The asks a thread waits on now, from what T3 has sent. */
function liveAsks(adapter: T3HostAdapter, state: Thread): AskInput[] {
  const { row } = state;
  const environmentId = adapter.host.id;
  const make = (kind: AskInput['kind'], askId: string, askAt: string, content: Omit<AskContent, 'threadTitle' | 'title'>) => ({
    id: scoped(environmentId, row.id) + '/' + askId, environmentId, nativeThreadId: row.id, askId, kind, askAt,
    content: { ...content, title: row.title, threadTitle: row.title },
  });
  const asks: AskInput[] = [...state.requests.values()].map((request) => {
    const summary = request.kind === 'user_input' ? 'Input requested in T3' : 'Review ' + request.kind.replaceAll('_', ' ') + ' in T3';
    return make('request', request.id, request.createdAt, {
      cardKind: 'decision', summary, body: summary, items: [], priority: 'high',
    });
  });
  if (asks.length) return asks;
  const closing = openClosingAsk(state.evidence);
  if (closing?.closing) {
    const summary = closing.closing.items[0]?.ask ?? 'Reply requested';
    asks.push(make('closing', closing.id, closing.updatedAt, {
      cardKind: 'decision', summary, body: closing.text || summary, items: closing.closing.items, priority: 'high',
    }));
  } else if (row.status === 'failed') {
    const last = latestClosing(state.evidence);
    // The agent's own FAILED report on this run is the card this device's reader files, under the
    // message's ID. Using that ID here lets this device's store recognise the same ask in any state.
    // A report is on the run when both name it, or else when it was written since the run started,
    // which T3's run list says when the thread list gives only the run's ID. Until then, a report
    // that names no run is on none, and the run has its placeholder.
    const run = latestRun(state);
    const report = last?.closing?.state === 'FAILED' && onRun(last, run) ? last : null;
    // A report that names its run keeps that run, even when the thread list names none.
    const own = report?.runId
      ? { id: report.runId, startedAt: run.startedAt ?? resolveRun({ id: report.runId, startedAt: null }, runList(state)).startedAt }
      : run;
    // A FAILED report that names no run, on a run T3 gives no start, may be this run's or an earlier
    // one's. While it is still the thread's latest word, the placeholder names it, so a card this
    // device's store holds for it, such as one an earlier build's reader filed, stays the failure's
    // one copy. Anything written after it, by a person or the agent, makes the failure a new one.
    const latestWord = (at: number) => state.evidence.humanAt <= at && state.evidence.marks.every((m) => m.at <= at);
    const untied = !report && last?.closing?.state === 'FAILED' && !last.runId && run.id && !run.startedAt && latestWord(last.at)
      ? last.id : null;
    // The card's words come from a report that may be this run's: its own, or the untied one, which
    // the store sets aside when another run holds it. A FAILED report of another run gives none, nor
    // its text, even while it is the thread's latest message.
    const words = report ?? (untied ? last : null);
    const summary = words?.closing?.items[0]?.ask ?? FAILED_RUN;
    const latest = row.latestVisibleMessage;
    const otherReport = !words && last?.closing?.state === 'FAILED' && latest?.id === last.id;
    // A placeholder's ID keeps what the thread list named, so it stays one card while T3's run list
    // fills in the rest. Only its content names the run, and no code reads a run out of the ID.
    asks.push(make('failed', report ? report.id : 'failed:' + (row.latestRunId || row.latestRunStartedAt || 'run'),
      report ? report.updatedAt : row.latestRunCompletedAt ?? row.updatedAt, {
        cardKind: 'failed_run', summary, body: words?.text ?? (otherReport ? null : latest?.text) ?? summary, items: [],
        priority: 'urgent', runId: own.id, runStartedAt: own.startedAt, ...(untied ? { untiedReport: untied } : {}),
      }));
  }
  return asks;
}

/**
 * How long a machine must have refused its pairing before that alerts. Sooner, another address of it may still be
 * tried, and Dusk may renew the pairing by itself: this device's own, at most once in five minutes.
 */
const REFUSED_MS = 6 * 60_000;

function signInCard(config: RuntimeConfig, adapter: T3HostAdapter): InboxCard {
  const summary = 'Pair ' + adapter.host.name + ' again';
  const id = '@signin/' + adapter.host.id;
  // T3 last took the pairing then. So each pairing that ends is news of its own, also after a restart.
  const since = adapter.host.routes.map((r) => r.lastSuccessAt ?? '').sort().at(-1) || adapter.host.addedAt;
  return {
    ...tags(adapter), id, fingerprint: id, threadId: null, threadTitle: null, threadLink: null,
    source: 't3', sourceRef: id, sender: adapter.host.name, channel: 'T3 Thread', kind: 'auth_grant',
    title: summary, summary, body: summary, workspace: classifyWorkspace(config, ''), priority: 'urgent',
    basePriority: 'urgent', score: 116, status: 'open', recommendedDefault: null, defaultDeadlinePkt: null,
    reversibleDefault: false, items: [], askCreatedAt: since, updatedAt: since,
    buriedTurns: 0, appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    metadata: { environment: { ...tags(adapter), request: false, signIn: true } },
  };
}

/** What a failed run's card says when T3 gives it no words of its own. */
const FAILED_RUN = 'Run failed';

function askCard(config: RuntimeConfig, adapter: T3HostAdapter, ask: StoredAsk, state?: Thread): InboxCard {
  const { content } = ask;
  const title = state?.row.title ?? content.threadTitle;
  const key = scoped(ask.environmentId, ask.nativeThreadId);
  const score = content.priority === 'urgent' ? 116 : 85;
  return {
    ...tags(adapter), id: ask.id, fingerprint: ask.id, threadId: key, threadTitle: title,
    threadLink: link(ask.environmentId, ask.nativeThreadId), source: 't3', sourceRef: ask.id,
    sender: adapter.host.name, channel: 'T3 Thread', kind: content.cardKind, title, summary: content.summary,
    body: content.body, workspace: classifyWorkspace(config, title), priority: content.priority,
    basePriority: content.priority, score, status: 'open', recommendedDefault: null, defaultDeadlinePkt: null,
    reversibleDefault: false, items: content.items, askMessageId: ask.kind === 'closing' ? ask.askId : null,
    askCreatedAt: ask.askAt, updatedAt: ask.updatedAt, buriedTurns: 0, appliedRuleIds: [], snoozedUntil: null,
    resolvedAt: null, resolutionNote: null,
    metadata: { environment: {
      ...tags(adapter), threadId: ask.nativeThreadId, askId: ask.askId, request: ask.kind === 'request', signIn: false,
      ...(content.runId ? { runId: content.runId } : {}),
    } },
  };
}

/** Whether an ask's thread is snoozed in T3: as T3's list says, or as last stored while that list is not here. */
const snoozed = (ask: Pick<StoredAsk, 'snoozedUntil'>, state?: Thread) =>
  time(state ? state.row.snoozedUntil : ask.snoozedUntil) > Date.now();
/** How many removed threads keep their workspace on record, so news of their removal can be filtered. */
const REMOVED_LIMIT = 1000;

/** Reads never await network I/O. Each socket publishes independently, including during recovery. */
export class EnvironmentAggregator {
  private hosts = new Map<string, Host>();
  /** The workspace each removed thread had, by thread key, newest last. */
  private removed = new Map<string, string>();
  /** Called once for each ask the first time it is seen. */
  onOpened?: (card: InboxCard) => void;
  /** Until when an ask is an old one, which `oldAsksUntil` reads: it never alerts when it is first seen or opens again. */
  oldUntil = -Infinity;
  /** Called with the card of each old ask that is first seen or opens again. */
  onQuiet?: (card: InboxCard) => void;

  constructor(private readonly config: RuntimeConfig, private readonly asks: EnvironmentAskStore) {}

  attach(adapter: T3HostAdapter) {
    const prior = this.hosts.get(adapter.host.id);
    this.hosts.set(adapter.host.id, { adapter, threads: prior?.threads ?? new Map(), providers: prior?.providers ?? [] });
  }

  /** A disconnected machine takes its asks with it. */
  remove(id: string) {
    this.hosts.delete(id);
    this.asks.forget(id);
  }

  update(id: string, event: StreamEvent) {
    const host = this.hosts.get(id);
    if (!host) return;
    if (event.type === 'thread.removed') this.rememberRemoved(id, host.threads.get(event.threadId));
    const listed = event.type === 'snapshot' ? new Set([...event.threads.map((t) => t.id), ...(event.unread ?? [])]) : null;
    if (listed) for (const [threadId, state] of host.threads) if (!listed.has(threadId)) this.rememberRemoved(id, state);
    const { ids, fresh, window } = reduce(host, event);
    this.settle(host, ids, listed, fresh, window ?? null);
  }

  private rememberRemoved(environmentId: string, state?: Thread) {
    if (!state) return;
    const key = scoped(environmentId, state.row.id);
    this.removed.delete(key);
    this.removed.set(key, classifyWorkspace(this.config, state.row.title));
    while (this.removed.size > REMOVED_LIMIT) this.removed.delete(this.removed.keys().next().value!);
  }

  /** The threads this inbox holds of a machine, by T3's ID. */
  threads(id: string): ReadonlyMap<string, Thread> { return this.hosts.get(id)?.threads ?? new Map(); }

  lookup(id: string, threadId: string) { return this.threads(id).get(threadId); }

  /**
   * Records the asks each changed thread waits on, and closes stored ones that T3 shows were dealt
   * with. `listed` names every thread of a full thread list: a stored ask whose thread is missing from
   * it left T3. Such an ask is weighed again like an open one once its thread is back. `fresh` marks a
   * full read from T3 that is newer than everything known about the thread; only such a read may open
   * again an ask that an older inference closed, or one that it shows nothing about. `window` is a
   * full read's messages in T3's own order, every one it sent, fresh or not.
   */
  private settle(host: Host, ids: readonly string[], listed: ReadonlySet<string> | null, fresh = false,
    window: readonly MessageMark[] | null = null) {
    const environmentId = host.adapter.host.id;
    for (const threadId of new Set(ids)) {
      const state = host.threads.get(threadId);
      if (!state) {
        for (const ask of this.asks.open(environmentId, threadId)) this.asks.resolve(ask.id, LEFT_LIST);
        continue;
      }
      const stored = this.asks.standing(environmentId, threadId);
      const runs = runList(state);
      const stillFailed = state.row.status === 'failed';
      // T3's order in a full read decides between messages of one moment: the people's messages it
      // lists before a message of the same moment answered something earlier. Nothing else decides.
      const first = (askId: string | null) => (fresh && window && askId ? sameMomentBefore(window, askId) : new Set<string>());

      // A person who wrote after a closed ask makes its closure final. A later read that lists first a
      // message of the ask's own moment, or no longer holds what superseded it, never opens it again.
      // Every message a full read sent counts, before any were dropped to the size limit. An answer
      // weighed against a report finished before the one recorded is no news: T3 sent that read before
      // the recorded report was finished, so it never makes the closure final nor moves that time back.
      for (const ask of this.asks.undoable(environmentId, threadId)) {
        if (ask.kind === 'request') continue;
        const later = window && ask.closure?.answered && ask.closure.tie ? laterHuman(window, ask) : null;
        const now = closureOf({ ...ask, kind: ask.kind }, state.evidence, stillFailed, runs);
        if (later) this.asks.confirmAnswered(ask.id, { ...ask.closure, by: later.id });
        else if (now?.answered && !now.tie) {
          const report = now.report ? { report: now.report, reportAt: now.reportAt ?? null }
            : { report: ask.closure?.report ?? null, reportAt: ask.closure?.reportAt ?? null };
          if (!(time(report.reportAt) < time(ask.closure?.reportAt))) this.asks.confirmAnswered(ask.id, { ...now, ...report });
        }
      }

      // The newest report filed for the thread marks the latest failure seen. Of two reports, the one
      // filed later is the newer one when both were written the same moment.
      const newest = this.asks.newestReport(environmentId, threadId);
      const latest = latestRun(state);
      const found = liveAsks(host.adapter, state).flatMap((ask): AskInput[] => {
        if (ask.kind !== 'failed') return [ask];
        if (!isPlaceholder(ask)) {
          // A read that no longer holds that newest report, and still holds an older one or one of
          // the same moment, never puts it in the newest one's place: the newest stays while open,
          // and once closed the other is no news either. Nor does a report of the newest one's moment
          // filed before it, which is the older of the two. Nor does a report of that moment or earlier
          // that a thread list sends on its own, filed or not: outside a full read, nothing shows it
          // came after the newest one in T3's order.
          const replayed = newest && time(newest.askAt) === time(ask.askAt) && this.asks.get(ask.id) !== null;
          const older = newest && newest.id !== ask.id && time(newest.askAt) >= time(ask.askAt) &&
            (replayed || !window || !state.evidence.marks.some((m) => m.id === newest.askId));
          if (!older) return [ask];
          // Such a report sent on its own is not kept either: held after the newest one, it would pass
          // for the thread's latest word at the next read that lists neither, and take the newest one's place.
          if (!window) state.evidence.marks = state.evidence.marks.filter((m) => m.id !== ask.askId);
          return stands(newest) ? [newest] : [];
        }
        // A thread list without message bodies names a failed run by the run alone. The agent's own
        // report on that run, already stored and not dealt with, stays the run's card, so the bodyless
        // list after a restart neither closes it nor files the run a second time. When the list or the
        // report names no run, the report is on the latest run if written since that run started,
        // as `onRun` decides; without a start time nothing shows a newer failure. A report written
        // before the run started is never its own, whatever run it was stored with. A run known by its
        // ID alone holds only a report stored with that ID: nothing shows when it started, so a report
        // stored with a start alone, or with no run, leaves that run its placeholder.
        return [stored.findLast((s) => {
          if (s.kind !== 'failed' || isPlaceholder(s)) return false;
          const reported = failedRunOf(s);
          if (latest.id && !latest.startedAt) return reported.id === latest.id;
          return (!latest.id || !reported.id || reported.id === latest.id) && time(s.askAt) >= time(latest.startedAt);
        }) ?? ask];
      });

      // A person who wrote after the failure answered it, as a reply check would find: the thread no
      // longer waits on that run, whatever a full read shows of its report. So did a person who
      // answered the same failure before under its other name, its report or its run's placeholder,
      // unless all that answer was is a message of the report's own moment that this read lists first.
      const failures = this.asks.answeredFailures(environmentId, threadId);
      const settled = failures.filter((s) => !(s.closure?.tie && s.closure.by && first(anchorOf(s)).has(s.closure.by)));
      // A copy of a report older than the one an answer on the thread recorded: T3 sent it before that
      // report was finished, so a person's message it lists after the copy may have come before the report.
      const outdated = (ask: AskInput) => failures.some((s) => s.closure?.report === ask.askId && time(s.closure.reportAt) > time(ask.askAt));
      const answers = new Map<AskInput, Closure>();
      for (const ask of found) {
        if (ask.kind !== 'failed') continue;
        const closed = closureOf({ ...ask, kind: 'failed' }, state.evidence, true, runs);
        const before = closed ? null : settled.find((s) => s.id !== ask.id && sameFailure(s, ask, runs));
        if (closed) answers.set(ask, closed);
        else if (before) {
          answers.set(ask, { ...before.closure, answered: true, report: before.closure?.report ?? anchorOf(before),
            reportAt: before.closure?.reportAt ?? (isPlaceholder(before) ? null : before.askAt) });
        }
        // A report that names its run, first seen with a person's answer to it, is filed closed with
        // that run, so a later read that holds neither still finds the run answered and opens no
        // placeholder for it, even when the thread list named no run until then. An outdated copy of
        // the report is never filed: the answer recorded for that report stands as it closed, and takes
        // from the copy only the run it names, when it names none, so a later read that names that run
        // finds it answered.
        const named = !isPlaceholder(ask) && state.evidence.marks.some((m) => m.id === ask.askId && m.runId);
        if (named && outdated(ask)) {
          for (const s of failures) if (anchorOf(s) === ask.askId) this.asks.nameRun(s.id, ask.content);
        } else if (named && closed) this.asks.fileAnswered(ask, closed);
      }
      const live = found.filter((ask) => !answers.has(ask));
      for (const ask of live) {
        // A full read may open again an ask that an inference closed: a closing block, or the
        // agent's own report on a failed run that is still the thread's latest word. A run's
        // placeholder, once its report replaced it, never opens again. An ask a person answered opens
        // again only when all the answer was is a message of the ask's own moment that reached this
        // inbox after the ask, and the read lists that very message before it.
        const reopen = fresh && (ask.kind === 'closing' || (ask.kind === 'failed' && !isPlaceholder(ask)));
        const recorded = this.asks.record(ask, reopen, first(ask.askId));
        const saved = this.asks.get(ask.id);
        if (!saved || saved.status !== 'open') continue;
        const old = (recorded === 'created' || recorded === 'reopened') && this.quietIfOld(host, saved, state);
        // An ask that waits for the reader shows and alerts when its wait ends, after a restart too.
        const left = this.wait(saved);
        if (left) this.watch(saved, left);
        else if (left === 0 && recorded === 'created' && !old && !snoozed(saved, state)) {
          this.onOpened?.(askCard(this.config, host.adapter, this.worded(saved), state));
        }
      }
      const current = new Set(live.map((ask) => ask.id));
      const failing = live.filter((ask) => ask.kind === 'failed');
      const answer = [...answers.values()][0] ?? null;
      for (const ask of stored) {
        if (current.has(ask.id)) continue;
        if (ask.kind === 'request') {
          if (state.finished.has(ask.askId) || (state.requestsKnown && !state.requests.has(ask.askId))) {
            this.asks.resolve(ask.id, NOT_PENDING);
          }
          continue;
        }
        // Another failed-run ask on the thread is newer news: a later failure, or the agent's own
        // report on this one, which this device's reader files under the report's message.
        if (ask.kind === 'failed' && failing.length) this.asks.resolve(ask.id, 'superseded_in_t3');
        // A person answered the thread's latest failure, so the run's placeholder, or an older
        // report, waits on nobody either, whatever time the thread list gave it.
        else if (ask.kind === 'failed' && answer) this.asks.resolve(ask.id, 'answered_in_t3', answer);
        else {
          const closed = closureOf({ ...ask, kind: ask.kind }, state.evidence, stillFailed, runs);
          if (closed) this.asks.resolve(ask.id, closed.note, closed);
          // A closing block that closed with its thread, and a full read shows nothing that dealt with
          // it. It stands, as it would had the thread stayed, unless a later one stored here replaced it.
          else if (fresh && ask.kind === 'closing' && ask.status === 'done') {
            if (this.asks.newestClosing(environmentId, threadId)?.id !== ask.id) this.asks.resolve(ask.id, 'superseded_in_t3');
            else if (this.asks.restore(ask.id)) this.quietIfOld(host, ask, state);
          }
        }
      }
      if (live.length || stored.length) this.asks.snooze(environmentId, threadId, state.row.snoozedUntil ?? null);
    }
    if (listed) {
      for (const ask of this.asks.open(environmentId)) {
        if (!listed.has(ask.nativeThreadId)) this.asks.resolve(ask.id, LEFT_LIST);
      }
    }
  }

  /** Keeps the card of an ask that was just first seen, or just opened again, from alerting when the ask is an old one. */
  private quietIfOld(host: Host, ask: StoredAsk, state: Thread): boolean {
    if (time(ask.askAt) > this.oldUntil) return false;
    this.onQuiet?.(askCard(this.config, host.adapter, ask, state));
    return true;
  }

  /** This device's stream asks that wait for the reader to file them, each with the timer that ends its wait. */
  private waiting = new Map<string, NodeJS.Timeout>();
  /** Called when an ask that waited shows, so the inbox is sent again. */
  onShown?: (environmentId: string) => void;

  /**
   * How much longer a stream ask waits before it shows, in milliseconds: 0 when it shows, null when
   * it never shows from the stream. Only this device's asks wait, and only for this device's reader.
   * Once the reader filed an ask, in any state, the store's card is its one copy. Until then the
   * stream's ask waits while a reader is present and has not failed its check, and never past the
   * fixed bound from when this inbox first saw it: no reader, slow, hung, failing or answering wrong
   * rows, hides a live ask for longer. A run's placeholder is held, too, by a card for the FAILED
   * report it names, which T3 gave nothing to tie to the run, unless that report was already held for
   * another run: a report is one run's, so a later run that fails always gets its own card.
   */
  private wait(ask: Pick<StoredAsk, 'id' | 'environmentId' | 'nativeThreadId' | 'askId' | 'createdAt' | 'content'>,
    reader: LocalHistoryState = localHistoryState(this.config)): number | null {
    if (ask.environmentId !== this.config.t3EnvironmentId) return 0;
    if (this.asks.heldLocally(ask.nativeThreadId, ask.askId)) return null;
    const untied = ask.content.untiedReport;
    if (untied && this.asks.heldLocally(ask.nativeThreadId, untied)
      && !this.asks.reportOfAnotherRun(ask.environmentId, ask.nativeThreadId, untied, ask.id, ask.content.runId || null)) return null;
    if (reader === 'unreadable') return 0;
    return Math.max(0, time(ask.createdAt) + READER_BOUNDS.askWaitMs - Date.now());
  }

  /**
   * The ask as its card words it. A run's placeholder took its words from the untied FAILED report it
   * names, which may be its own run's. Once the store shows another run holds that report, they are
   * that run's, and the placeholder says only that its run failed.
   */
  private worded<T extends Pick<StoredAsk, 'id' | 'environmentId' | 'nativeThreadId' | 'content'>>(ask: T): T {
    const untied = ask.content.untiedReport;
    if (!untied || !this.asks.reportOfAnotherRun(ask.environmentId, ask.nativeThreadId, untied, ask.id, ask.content.runId || null)) {
      return ask;
    }
    return { ...ask, content: { ...ask.content, summary: FAILED_RUN, body: FAILED_RUN } };
  }

  /** Shows and alerts a waiting ask when its wait ends, unless the reader filed it first. */
  private watch(ask: StoredAsk, left: number) {
    if (this.waiting.has(ask.id)) return;
    const timer = setTimeout(() => this.release(ask.id), left);
    timer.unref?.();
    this.waiting.set(ask.id, timer);
  }

  /** Looks at a waiting ask again: it shows and alerts once, waits on, or gives way to the store's card. */
  private release(id: string) {
    clearTimeout(this.waiting.get(id));
    this.waiting.delete(id);
    const ask = this.asks.get(id);
    const host = ask ? this.hosts.get(ask.environmentId) : undefined;
    if (!ask || ask.status !== 'open' || !host) return;
    const left = this.wait(ask);
    if (left === null) return;
    if (left > 0) {
      this.watch(ask, left);
      return;
    }
    const state = host.threads.get(ask.nativeThreadId);
    if (!snoozed(ask, state)) this.onOpened?.(askCard(this.config, host.adapter, this.worded(ask), state));
    this.onShown?.(ask.environmentId);
  }

  /** The reader was just checked: an ask that waited for a reader that does not read shows now. */
  readerChecked() {
    for (const id of [...this.waiting.keys()]) this.release(id);
  }

  /** Stops every wait, as the server closes. */
  stop() {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }

  /**
   * The open ask a reply may answer: stored, still open, on this thread, not a T3 request, and not
   * one this device's own store already holds. The same rule decides what the inbox shows.
   */
  replyTarget(environmentId: string, threadId: string, cardId: string): StoredAsk | null {
    const host = this.hosts.get(environmentId);
    const ask = this.asks.get(cardId);
    if (!host?.adapter.host.enabled || !ask || ask.status !== 'open' || ask.kind === 'request') return null;
    if (ask.environmentId !== environmentId || ask.nativeThreadId !== threadId) return null;
    const state = host.threads.get(threadId);
    if (!state || snoozed(ask, state) || this.wait(ask) !== 0) return null;
    return ask;
  }

  /**
   * A reply went out through this ask. It is answered even when a read closed it while the reply
   * was on its way, such as a run's placeholder that the run's own report replaced. For a failed run,
   * so is every other open failed-run ask on the thread for the same run: the reply answers the
   * failure, under whichever name the inbox holds it now, through a restart and a pruned read too.
   * A reply to an ask on no run T3 names by its ID, even one whose start is known, never answers an
   * ask for a run T3 names, or one filed for a later moment, as `replyCovers` decides: either may be
   * a newer failure.
   */
  answered(id: string) {
    const ask = this.asks.get(id);
    if (!ask) return;
    if (ask.kind !== 'failed') {
      this.asks.answer(id, { answered: true });
      return;
    }
    const state = this.hosts.get(ask.environmentId)?.threads.get(ask.nativeThreadId);
    const runs = state ? runList(state) : [];
    const same = this.asks.open(ask.environmentId, ask.nativeThreadId)
      .filter((other) => other.id !== id && other.kind === 'failed' && replyCovers(ask, other, runs));
    // The report the answer covers: the ask's own, or for a run's placeholder, the run's report.
    const report = !isPlaceholder(ask) ? ask.askId
      : ask.closure?.report ?? same.find((other) => !isPlaceholder(other))?.askId ?? null;
    this.asks.answer(id, { answered: true, report });
    for (const other of same) this.asks.answer(other.id, { answered: true, report: isPlaceholder(other) ? report : other.askId });
  }

  /**
   * What may alert the operator of enabled machines: their open asks, neither snoozed in T3 nor waiting, and a
   * machine that must be connected again, since nothing it asks arrives until then.
   */
  pushable(): InboxCard[] {
    const refusedLong = (card: InboxCard) => {
      const since = this.hosts.get((card.metadata.environment as EnvironmentSource).environmentId)?.adapter.refusedSince;
      return since != null && Date.now() - since > REFUSED_MS;
    };
    return this.feed().cards.filter((card) => !isHostAlert(card) || refusedLong(card));
  }

  /**
   * The workspace a paired machine's thread belongs to, for a thread key such as `@machine/thread`.
   * A thread removed from T3 keeps the workspace it had, so its removal stays out of a hidden context.
   */
  workspaceOf(key: string): string | null {
    for (const [environmentId, host] of this.hosts) {
      const prefix = '@' + environmentId + '/';
      if (!key.startsWith(prefix)) continue;
      const state = host.threads.get(key.slice(prefix.length));
      if (state) return classifyWorkspace(this.config, state.row.title);
    }
    return this.removed.get(key) ?? null;
  }

  /**
   * The feed the browser may read on its own: no ask this device's store already holds in any state,
   * and no card, thread, run, request or link from a hidden context. Host alerts move to a visible
   * workspace, as in the inbox.
   */
  publicFeed(hiddenWorkspaceIds: ReadonlySet<string>) {
    const feed = this.feed();
    const hiddenKeys = new Set(feed.workstreams
      .filter((w) => isWorkspaceHidden(w.workspace, hiddenWorkspaceIds)).map((w) => w.threadId));
    const shown = (environmentId: string, threadId: string) => !hiddenKeys.has(scoped(environmentId, threadId));
    const visibleWorkspace = this.config.workspaces.find((ws) => !hiddenWorkspaceIds.has(ws.id))?.id;
    const asks = feed.cards;
    const activeRunsByThread = Object.fromEntries(Object.entries(feed.activeRunsByThread).filter(([key]) => !hiddenKeys.has(key)));
    return {
      ...feed,
      cards: filterCardsForView(asks, hiddenWorkspaceIds, visibleWorkspace),
      workstreams: feed.workstreams.filter((w) => !hiddenKeys.has(w.threadId)),
      threads: feed.threads.filter((t) => shown(t.environmentId, t.threadId)),
      requests: feed.requests.filter((r) => shown(r.environmentId, r.nativeThreadId)),
      activeRuns: Object.values(activeRunsByThread),
      activeRunsByThread,
    };
  }

  /**
   * Each paired machine's live thread list, read from memory. The wire filter has already kept only
   * threads a person started that are not archived, settled or deleted. A machine turned off in
   * Connections is listed with none, so setup can say it is off.
   */
  threadLists(): MachineThreadList[] {
    return [...this.hosts.values()].map(({ adapter, threads }) => ({
      environmentId: adapter.host.id,
      ...(adapter.host.id === this.config.t3EnvironmentId ? { thisDevice: true } : {}),
      label: adapter.host.name,
      state: listState(adapter),
      threads: adapter.host.enabled ? [...threads.values()].map(({ row }) => ({ id: row.id, title: row.title })) : [],
    }));
  }

  /** Those threads of every machine that pass. Only those are put together, because a click waits for them. */
  liveThreads(passes: (thread: { id: string; title: string }) => boolean): LiveThread[] {
    return [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled).flatMap(({ adapter, threads }) => {
      const { environmentId, environmentName, stale } = tags(adapter);
      return [...threads.values()].filter(({ row }) => passes(row)).map((state) => {
        const { row } = state;
        const open = this.asks.open(environmentId, row.id).filter((ask) => !snoozed(ask, state) && this.wait(ask) === 0);
        return {
          threadId: scoped(environmentId, row.id), nativeThreadId: row.id, title: row.title, workspace: classifyWorkspace(this.config, row.title),
          status: statusOf(state, open), threadLink: link(environmentId, row.id), lastActivityAt: row.updatedAt,
          offline: stale ? environmentName : null, isThisDevice: environmentId === this.config.t3EnvironmentId,
        };
      });
    });
  }

  feed() {
    const cards: InboxCard[] = [];
    const workstreams: Workstream[] = [];
    const activeRunsByThread: Record<string, ActiveRunInfo> = {};
    const enabled = [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled);
    const reader = localHistoryState(this.config);
    const providers = enabled.flatMap(({ adapter, providers }) => providers.map((p) => ({ ...p, ...tags(adapter) })));
    const threads = enabled.flatMap(({ adapter, threads }) => {
      const info = tags(adapter);
      if (adapter.status === 'sign_in') cards.push(signInCard(this.config, adapter));
      const byThread = new Map<string, StoredAsk[]>();
      for (const ask of this.asks.open(adapter.host.id)) {
        // An ask that waits for this device's reader, or that the store already holds, is neither
        // shown nor counted here: not as a card, and not in the thread's status, count or summaries.
        if (this.wait(ask, reader) !== 0) continue;
        byThread.set(ask.nativeThreadId, [...(byThread.get(ask.nativeThreadId) ?? []), ask]);
      }
      // A stored ask keeps its card while its machine is unreachable or before the thread list arrives.
      for (const [threadId, asks] of byThread) {
        const state = threads.get(threadId);
        cards.push(...asks.filter((ask) => !snoozed(ask, state)).map((ask) => askCard(this.config, adapter, this.worded(ask), state)));
      }
      return [...threads.values()].map((state) => {
        const row = state.row;
        const threadId = scoped(info.environmentId, row.id);
        const threadLink = link(info.environmentId, row.id);
        const source = { ...info, threadLink, nativeThreadId: row.id };
        const requests = [...state.requests.values()].map((r) => ({ ...r, ...source }));
        const open = (byThread.get(row.id) ?? []).filter((ask) => !snoozed(ask, state));
        const activeRun = row.activeRunId && active.has(row.status) ? {
          ...source, runId: row.activeRunId, status: row.status === 'running' || row.status === 'waiting'
            ? 'running' as const : 'starting' as const,
          startedAt: row.latestRunStartedAt ?? row.updatedAt, provider: row.providerInstanceId,
        } : null;
        if (activeRun) activeRunsByThread[threadId] = activeRun;
        workstreams.push({
          ...source, id: threadId, threadId, title: row.title, workspace: classifyWorkspace(this.config, row.title),
          status: statusOf(state, open),
          activeProvider: row.providerInstanceId, activeModel: row.modelSelection.model, lane: 'unknown',
          blockedOnMeCount: open.length, blockedOnMeSummary: open.map((ask) => this.worded(ask).content.summary),
          waitingOnOthersCount: 0, waitingOnOthersSummary: [], runningSummary: state.queue.size ? [state.queue.size + ' queued'] : [],
          runningWorkersCount: row.runningSubagentCount ?? 0, activeRun, hasActiveRun: Boolean(activeRun),
          itemCount: row.itemCount ?? 0, compactionRisk: false, openPrs: [], lastActivityAt: row.updatedAt,
        });
        return { ...source, threadId: row.id, title: row.title, status: row.status, requests, activeRun,
          queuedRuns: [...state.queue], latestMessage: row.latestVisibleMessage };
      });
    });
    return { cards, workstreams, threads, activeRunsByThread, providers,
      requests: threads.flatMap((t) => t.requests), activeRuns: Object.values(activeRunsByThread),
      subscriptions: providers.map(({ models, ...p }) => p),
      environments: enabled.map(({ adapter }) => ({ ...tags(adapter), status: adapter.status })) };
  }

  /**
   * Whether a card of this device's store shows as this device's. This inbox reads only the T3 profile
   * it is bound to, so a card filed under that profile does. A card an earlier build filed under another
   * machine stored here, such as a profile an install of `main` switched away from, is that machine's,
   * and one filed under an ID no machine here has has nowhere else to show. A card filed through the placeholder of an install
   * not bound yet names none: when another paired machine holds its ask open, such as this device's own
   * T3 paired by a network link, that machine's copy is the one that shows.
   */
  private ownCard(card: InboxCard, localId: string): boolean {
    const filed = /^t3-thread:\/\/v2\/([^/]+)\//.exec(card.threadLink ?? '')?.[1];
    if (filed && filed !== 'local') return filed === localId || !this.hosts.has(filed);
    const request = card.metadata?.t3RuntimeRequest as { requestId?: unknown } | undefined;
    const askId = card.askMessageId ?? (typeof request?.requestId === 'string' ? request.requestId : null);
    if (!card.threadId || !askId) return true;
    return !this.asks.openHolders(card.threadId, askId)
      .some((id) => id !== localId && this.hosts.get(id)?.adapter.host.enabled);
  }

  /**
   * Adds what every machine reports to a snapshot of the local store. `base` already leaves hidden
   * workspaces out, so the live rows leave them out too. Otherwise a hidden thread would pass for one
   * the store has not read yet, and come straight back.
   */
  merge(base: DashboardSnapshot, hiddenWorkspaceIds: ReadonlySet<string>): DashboardSnapshot {
    if (!this.hosts.size) return base;
    const localId = this.config.t3EnvironmentId;
    const local = this.hosts.get(localId)?.adapter;
    const active = local?.host.enabled ?? true;
    const localTags = local ? tags(local) : {
      environmentId: localId, environmentName: 'This device', environmentKind: 'desktop', activeRoute: 'local', stale: false,
    };
    const localMeta = (id: string) => ({ ...localTags, threadLink: link(localId, id) });
    const cards = base.cards.flatMap((c) => c.threadId && c.source !== 'health'
      ? active && this.ownCard(c, localId) ? [{ ...c, ...localMeta(c.threadId) }] : [] : [c]);
    const feed = this.feed();
    // This device's own stream gave way to the store above, ask by ask, so its asks show once.
    const asks = feed.cards;
    const added = filterCardsForView(asks, hiddenWorkspaceIds, base.workspaces[0]?.id);
    const liveStreams = filterItemsByVisibleWorkspaces(feed.workstreams, hiddenWorkspaceIds);
    const byId = new Map(liveStreams.map((w) => [w.threadId, w]));
    const activeRunsByThread: Record<string, ActiveRunInfo> = Object.fromEntries(
      liveStreams.flatMap((w) => w.activeRun ? [[w.threadId, w.activeRun]] : []));
    if (active) {
      for (const [id, run] of Object.entries(base.activeRunsByThread ?? {})) {
        activeRunsByThread[id] = { ...run, ...localMeta(id) };
      }
    }
    const workstreams = active ? base.workstreams.map((w) => {
      const key = scoped(localId, w.threadId);
      const current = byId.get(key);
      const original = { ...w, ...localMeta(w.threadId) };
      // The store's thread is the one listed, so the stream's copy of its run is dropped whatever
      // this device's status. Only the live overlay waits for this device to be online.
      if (current) delete activeRunsByThread[key];
      if (!current || local?.status !== 'online') return original;
      // Existing local IDs carry audit receipts and workspace settings. Overlay live data in place.
      if (current.activeRun) activeRunsByThread[w.threadId] = current.activeRun;
      else delete activeRunsByThread[w.threadId];
      return {
        ...original, activeRun: current.activeRun, hasActiveRun: current.hasActiveRun,
        activeModel: current.activeModel, activeProvider: current.activeProvider, lastActivityAt: current.lastActivityAt,
        status: w.blockedOnMeCount ? w.status : current.status,
      };
    }) : [];
    const localStreams = new Set(workstreams.map((w) => w.threadId));
    const streams = liveStreams.filter((w) => !(w.threadId.startsWith('@' + localId + '/') &&
      localStreams.has(w.threadId.slice(localId.length + 2))));
    const open = [...cards, ...added].filter((c) => c.status === 'open');
    const counts = { ...base.counts, needsYou: open.length, urgent: open.filter((c) => c.priority === 'urgent').length,
      buried: open.filter((c) => c.buriedTurns > 0).length };
    // The store counted its own cards, hidden ones too. Only the stored asks hold the machines' asks.
    const waiting = asks.filter((c) => !isHostAlert(c));
    const contextVisibility = base.contextVisibility && {
      ...base.contextVisibility,
      contexts: base.contextVisibility.contexts.map((context) => ({
        ...context,
        activeItemCount: context.activeItemCount + waiting.filter((c) => context.workspaceIds.includes(c.workspace)).length,
      })),
    };
    // The machines' lists ride along for the browser. They are not part of the stored snapshot type.
    const result = {
      ...base, counts, contextVisibility, cards: [...cards, ...added], workstreams: [...workstreams, ...streams],
      activeRunsByThread,
      environments: feed.environments, environmentProviders: feed.providers, environmentSubscriptions: feed.subscriptions,
    };
    return result;
  }
}
