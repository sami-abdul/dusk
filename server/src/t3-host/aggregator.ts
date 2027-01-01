import { isDeepStrictEqual } from 'node:util';
import type { Ending } from '../asks/endings.js';
import { MOST } from '../asks/question.js';
import { asksForAccessBefore } from '../asks/reading.js';
import { readingSteps, withSteps } from './conversation.js';
import { endingHash } from '../asks/readings.js';
import { readableText } from '../long-texts.js';
import { ASKED_AGAIN } from '../activity.js';
import { createLanesAdapter } from '../adapters/lanes.js';
import { asksSame, repeatsPlain } from '../collectors/same-question.js';
import { localHistoryState } from '../adapters/t3-history.js';
import type { LanesAdapter } from '../adapters/types.js';
import { hasItems, itemsOf, repeatsOpenItems } from '../answers/question.js';
import { closedByWords, isClosedByWords, type AnswerReader, type OpenAsk, type PersonsWords, type WordsRead } from '../answers/reader.js';
import { asksForSomething, theirAsk, type AskedAt } from '../collectors/t3.js';
import { cleanMaskedCard, cleanMaskedText, eligibleThread, hasMaskedLink } from '../collectors/t3-sign-in-links.js';
import { classifyWorkspace, isExcludedThreadTitle, isOpenedByPerson, isOperatorRootThread } from '../config.js';
import type { GroupOf } from '../contexts/grouping.js';
import { cardsForView, isHidden, outsideHidden } from '../contexts/service.js';
import type { Store } from '../db.js';
import type { KnownPulls } from '../pulls/known-pulls.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { askAlias } from '../services/push.js';
import type { ActiveRunInfo, DashboardSnapshot, InboxCard, RuntimeConfig, T3Project, Workstream } from '../types.js';
import type { T3HostAdapter } from './adapter.js';
import { howApprovalEnded, isClaudeDriver, matchesSibling, resolvedApprovalKind } from './approvals.js';
import { alertInfo, isHostAlert, type AlertInfo } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import { planMachine } from '@dusk/shared/sorting';
import { approvalLine, combineApprovalVersion, isT3ApprovalKind } from '@dusk/shared/t3-approvals';
import { questionsText } from '@dusk/shared/t3-asks';
import { signInLine, signInOf, type CardSignIn } from '@dusk/shared/t3-sign-ins';
import type { EnvironmentSource, HostStatus, RunFailure, ScanMachineState } from '@dusk/shared/types';
import {
  anchorOf, closedIn, closureOf, copiesIn, emptyEvidence, failedRunOf, finishedInTurn, holdsDraft, inOrder, isForAgent, isHeld, isTakenBack, isInPassing, isPlaceholder,
  lastSaid, latestClosing, laterHuman, newestAsking, newestOf, notAnswers, noteGap, noteHuman, noteMessage, noteRead, noteStarters, onOneRun, onRun, openClosingAsks,
  openPlainAsk, plainAsks, replyCovers, resolveRun, runMovedOn, sameFailure, sameMomentBefore, saysDone, saysNothingNew, stands, stopped, takenBackBy, tellsOfFailure, time,
  wasAnswered, withAsides, withoutCopies, wordedAt, BEHIND, LEFT_LIST, NOT_PENDING, RECOVERED, UNDONE,
  type AskContent, type AskInput, type Aside, type Closure, type EnvironmentAskStore, type MessageMark, type RunRef, type RunStart,
  type StoredAsk, type ThreadEvidence,
} from './asks.js';
import { LinkedCards, scoped, shownAsk } from './linked-cards.js';
import { LinkedDrafts } from './linked-drafts.js';
import { linkedSource, type LinkedSource } from './linked-source.js';
import { listedProject, setupOf } from './new-thread.js';
import { openInPassing } from './passing-asks.js';
import type { MachinePlans } from './plan-checks.js';
import type { T3ProviderLimits } from './provider-limits.js';
import { headline, howItEnded, keep, signInEnd, told, UNREAD_QUESTION, type KeptQuestion } from './questions.js';
import { askOfReply } from './reply-ids.js';
import {
  says, type ActionItem, type ApprovalItem, type Failure, type ForCards, type Message, type NewThreadSettings, type Project, type Projection, type Provider,
  type QuestionItem, type Run, type RuntimeRequest, type ShellThread, type SignIn, type StreamEvent,
} from './types.js';
import type { MachineWork, WorkList, WorkThread } from './work-list.js';

type Pending = NonNullable<ShellThread['pendingRuntimeRequest']>;
type Why = Pick<Failure, 'runId' | 'reason' | 'limitEndsAt'>;
/** Cached words of a form, bound to the occurrence that asked it so an older form's words never leak onto a later one under the same ID. */
type QuestionWords = {
  /** Which occurrence of the request `value` belongs to (`time(createdAt)`), or null when heard live without a pending request. */
  at: number | null;
  itemId: string;
  /** Whether `value` came from a thread read tied to `at`, rather than a live `question.updated`. */
  fromRead: boolean;
  value: KeptQuestion | null;
  /** Live words heard after `at` already held words, held for a later pending request arriving under the same ID. */
  fresh?: { itemId: string; value: KeptQuestion | null };
};
type Thread = {
  row: ShellThread;
  /** Pending runtime requests. */
  requests: Map<string, Pending>;
  /** The pending set is T3's whole list, not one request the thread list named. */
  requestsKnown: boolean;
  /** Newest `createdAt` seen for each non-sign-in request ID, kept even when it leaves `requests`. */
  lastRequestAt: Map<string, number>;
  /** Requests T3 reported as no longer pending, with when each had come up. The next step of an agent can need one under the same ID. */
  finished: Map<string, number>;
  /** Requests that were over and that T3 waits on once more, until their asks are open again. */
  again: Set<string>;
  /** What T3 said of how requests ended, until their asks have it. */
  ends: Map<string, { end: RuntimeRequest; isLive: boolean }>;
  /** The words of its questions, by the ID of the request. Null `value` for words that a card cannot show. */
  questions: Map<string, QuestionWords>;
  /** Questions whose words were ambiguous when a later occurrence arrived and need a fresh read from T3. */
  rereadQuestions: Set<string>;
  /** Which words its approvals have, by the ID of the request. */
  approvals: Map<string, ApprovalItem>;
  /** Recent tool/action entries of the thread (hashes & coordinates only, never plaintext), for pairing with approvals. */
  actions: Map<string, ActionItem>;
  /** The sign-ins it waits for, by their ID. Their words are here alone, and are never stored. */
  signIns: Map<string, SignIn>;
  /** Those of which T3 said what they ask, or was asked it, since it sent its whole list. */
  readSignIns: Set<string>;
  /** Those with a card that T3's list does not name, until T3 has said how they stand or how they ended. */
  unnamedSignIns: Set<string>;
  queue: Set<string>;
  /** Runs that were taken back in T3, and the messages that started them. */
  takenBack: Set<string>;
  /** T3 has sent the thread's messages since the machine connected. */
  read: boolean;
  evidence: ThreadEvidence;
  /** When each run T3 has listed started, by run ID. */
  runStarts: Map<string, string>;
  /** What T3 last said of how each of those runs goes, or how it ended. */
  runStates: Map<string, string>;
  /** Runs that never started, as far as T3 said: what the person wrote for one waits for its turn, or never gets one. */
  unbegun: Map<string, 'waits' | 'never'>;
  /** T3's list says that a person wrote something that is not here yet: its number of the row that did, and since when. */
  unseen: { sequence: number; since: number } | null;
  /** What went wrong in its runs, as the thread itself tells it: a step of a run, or the run itself. */
  wrong: Failure[];
  /** Why its latest run failed. The thread itself says it right before the run ends, and T3's list after. */
  why: Why | null;
  /**
   * T3's number of the last message in which the thread itself spoke of its latest run, and of its
   * requests. T3 sends a row of its list a moment later, so one with a lower number is older news of both.
   */
  said: { run: number; requests: number };
  /** Runs that its row called over, whose last messages may not be here yet, and '' while nothing of it is. They come with the next read. */
  behind: Set<string>;
  /** The ask whose card others of the thread can wait behind, until a person puts that card away, or null. */
  waitsBehind: string | null;
  /** Another number each time T3 said something that the thread's conversation may show. */
  news: number;
};
/**
 * What the person's words settle in an ask, as far as they are read, and their messages that do not answer it by the rules on
 * words. `waits`: T3 says that they wrote something that is not here yet, so nothing closes the ask before it is.
 */
interface Weighed { read: WordsRead | null; asides: readonly Aside[]; waits?: boolean }
const NO_WORDS: Weighed = { read: null, asides: [] };
const awaitingWords = ({ waits, read }: Weighed) => waits || [...read?.words.values() ?? []].includes('wait');
const hasUnreadWords = ({ waits, read }: Weighed) => waits || [...read?.words.values() ?? []].some((how) => how !== 'read');
/** What a thread shows of its messages, and of how far the agent got with them. */
type Talk = Pick<Thread, 'evidence' | 'runStarts' | 'runStates' | 'unbegun' | 'unseen'>;
let lastNews = 0;
/** How many runs' start times a thread keeps: the ones that started last, and always its latest and active runs. */
const RUN_LIMIT = 100;
/** A run that went on when T3 last listed it, and is over. T3 does not say how it ended. */
const OVER = 'over';

/**
 * Notes when runs started, and how they go unless the news is `late`. T3 may list runs newest first or
 * oldest first, so the ones dropped past the limit are those that started earliest, never the order they
 * came in, and never the run the thread list names as its latest or active one.
 */
function noteRuns(state: Pick<Thread, 'runStarts' | 'runStates' | 'unbegun' | 'row'>,
  runs: readonly { id?: string | null; startedAt?: string | null; status?: string }[], late = false) {
  for (const run of runs) {
    if (!run.id || !run.startedAt) continue;
    state.runStarts.set(run.id, run.startedAt);
    state.unbegun.delete(run.id);
    if (run.status && !late) state.runStates.set(run.id, run.status);
  }
  const extra = state.runStarts.size - RUN_LIMIT;
  if (extra <= 0) return;
  const kept = new Set([state.row.latestRunId, state.row.activeRunId].filter(Boolean));
  const earliest = [...state.runStarts].filter(([id]) => !kept.has(id))
    .sort(([, a], [, b]) => (time(a) === time(b) ? 0 : time(a) < time(b) ? -1 : 1));
  for (const [id] of earliest.slice(0, extra)) {
    state.runStarts.delete(id);
    state.runStates.delete(id);
  }
}

/** How a run stands that has no start: its message waits for the agent, or was taken out of the queue, or could not begin. */
const NOT_BEGUN = new Map<string, 'waits' | 'never'>([['queued', 'waits'], ['preparing', 'waits'], ['starting', 'waits'], ['cancelled', 'never'], ['failed', 'never']]);

/** Notes of a run whether it has begun. Only T3's word on the run itself says so: a row of the list can leave its start out. */
function noteBegun({ unbegun, runStarts }: Pick<Thread, 'unbegun' | 'runStarts'>, { id, status, startedAt }: Run) {
  const how = startedAt || runStarts.has(id) ? undefined : NOT_BEGUN.get(status);
  unbegun.delete(id);
  if (how) unbegun.set(id, how);
  if (unbegun.size > RUN_LIMIT) unbegun.delete(unbegun.keys().next().value!);
}

/** What T3 says of how a person's message got on: the agent has it, it waits for its turn, or it never gets one. Null while T3 says nothing. */
function reachOf({ runStarts, runStates, unbegun, evidence }: Talk, { runId }: MessageMark): 'heard' | 'waits' | 'never' | null {
  if (!runId) return null;
  if (runStates.get(runId) === UNDONE) return 'never';
  const how = unbegun.get(runId);
  // A run in which the agent wrote did begin, whatever T3 says of it.
  if (how === 'waits' || (how && !evidence.marks.some((m) => m.agent && m.runId === runId))) return how;
  return how || runStarts.has(runId) ? 'heard' : null;
}

/** Whether the agent had not read a message yet when it wrote something at `at`. */
function wasUnread(talk: Talk, mark: MessageMark, at: number): boolean {
  const reach = reachOf(talk, mark);
  return reach === 'waits' || (reach === 'heard' && time(talk.runStarts.get(mark.runId!)) >= at);
}

/** Whether the agent asks a person for something at the end of a message. */
const isAsking = ({ streaming, closing, plain, passing }: MessageMark) => !streaming && (plain !== null || passing !== null || asksForSomething(closing));

/** What another message of the thread of an ask asks itself, as far as its words say it. */
function askIn(mark: MessageMark, { environmentId, nativeThreadId, content: { title, threadTitle } }: AskInput): AskInput {
  const { id, closing, plain, passing, finishedAt: askAt, writtenAt } = mark;
  const summary = plain?.ask ?? closing?.items[0]?.ask ?? 'Reply requested';
  return { id: scoped(environmentId, nativeThreadId) + '/' + id, environmentId, nativeThreadId, askId: id, askAt,
    kind: passing ?? (closing ? 'closing' : 'plain'),
    content: { cardKind: 'decision', title, threadTitle, summary, body: mark.text || summary, items: closing?.items ?? [], priority: 'high', writtenAt } };
}

/** A message of the person as the reader of answers takes it. */
const asWords = (mark: MessageMark): PersonsWords => ({ messageId: mark.id, text: mark.words ?? '', at: wordedAt(mark) });

/** How long T3 may take to send the words of a message that its list only gives the time of. After that the time alone counts. */
const WORDS_FOLLOW_MS = 30_000;
const isLate = ({ unseen }: Pick<Thread, 'unseen'>) => unseen !== null && Date.now() - unseen.since >= WORDS_FOLLOW_MS;
/** Whether the newest message of a person that T3's list tells of is here. */
const isHere = ({ marks, humanAt }: ThreadEvidence) => marks.some((mark) => mark.human && time(wordedAt(mark)) >= humanAt);
/** Whether a person wrote something whose words are still on their way. */
const isBehindWords = ({ unseen, evidence }: Talk) => unseen !== null && !isLate({ unseen }) && !isHere(evidence);

const runList = (state: Thread): RunStart[] => [...state.runStarts].map(([id, startedAt]) => ({ id, startedAt }));

/**
 * The thread's latest run as the thread list names it, by its ID, its start or both, with the half
 * it leaves out taken from T3's run lists. A report written before that run started is never its own.
 */
function latestRun(state: Thread): RunRef {
  const { row } = state;
  return resolveRun({ id: row.latestRunId || null, startedAt: row.latestRunStartedAt || null }, runList(state));
}
/** Whether the agent works in a thread, or will as soon as it gets to a message that waits. */
const atWork = ({ row, queue }: Thread) => active.has(row.status) || row.status === 'queued' || queue.size > 0;
/** What a thread shows as. It waits on the person while a card of it is on the list. A failure that is snoozed in T3 does not count. */
function statusOf({ row, queue }: Thread, waits: boolean): Workstream['status'] {
  if (waits) return 'needs_you';
  if ((row.activeRunId && active.has(row.status)) || queue.size || row.status === 'queued') return 'running';
  return row.status === 'failed' && !lasts(row.snoozedUntil) ? 'failed' : 'idle';
}
/** A thread of the store as the cards on the list leave it, when some of its open ones are not on it. */
function waitingOn(thread: Workstream, cards: readonly InboxCard[]): Workstream {
  const open = cards.filter((c) => c.threadId === thread.threadId && c.status === 'open');
  const quiet = thread.hasActiveRun ? 'running' : thread.waitingOnOthersCount > 0 ? 'waiting_others' : 'idle';
  return { ...thread, blockedOnMeCount: open.length, blockedOnMeSummary: open.map((c) => c.summary),
    status: open.some((c) => c.kind === 'failed_run') ? 'failed' : open.length ? 'needs_you' : quiet };
}
type Host = {
  ending: (threadId: string) => ThreadEvidence['ending'];
  adapter: T3HostAdapter; threads: Map<string, Thread>; providers: Provider[];
  /** What a new thread there goes by, as T3 last sent it: its projects, its plans and its settings. */
  projects: Map<string, Project>; plans: readonly T3ProviderLimits[]; settings: NewThreadSettings | null;
  /** When T3 last sent its list of plans, or 0. */
  plansAt: number;
  /** When T3 last sent anything. What it holds is known up to then. */
  heardAt: number;
  /** T3 sent its whole list at least once since this server started, however empty. */
  listed: boolean;
  /** While its threads are read for the first time since it connected. */
  back?: Back;
};
/**
 * A machine that is back. What its agents asked while nobody listened comes at once, dozens of questions after a
 * week away, so one alert tells of all of them. `left` are the threads that have yet to be read, `until` is when
 * the newest thing in its list happened, and `cards` are the cards to tell of. What is asked later is news by itself.
 */
interface Back { left: Set<string>; until: number; cards: Set<string>; ends?: NodeJS.Timeout }
/** How long the first of these cards waits for the others. T3 can take long to answer for all its threads. */
const TOGETHER_MS = 30_000;
/** A machine's thread, for a page that only links to it. */
export type LiveThread = Pick<Workstream, 'threadId' | 'title' | 'workspace' | 'status' | 'threadLink' | 'lastActivityAt'> & {
  nativeThreadId: string;
  groupId: string | null;
  /** The machine's name while it is not connected: what is known of its threads can be old. */
  offline: string | null;
  /** This device's own T3, whose threads the store also lists when something reads its history. */
  isThisDevice: boolean;
};
/** One machine's threads, as setup's read of the plans and the search for workstreams take them. */
export interface MachineThreadList {
  environmentId: string;
  label: string;
  /** How far its list is. Only with `read` does an empty list mean that it has no threads. */
  state: ScanMachineState;
  /** This device's own T3, whose threads the history reader also reads. */
  thisDevice?: boolean;
  /** Its whole list arrived at least once, so what is here is known even while it is away. */
  arrived?: boolean;
  threads: { id: string; title: string }[];
  /** How many cards of this machine are on the list now: what waits for the person there, by the rules of the Inbox. */
  waiting?: number;
  /** How many of its threads have yet to be read. Until then more can wait than `waiting` says. */
  unread?: number;
}
/** What the agent of a thread wrote last, and when the person last wrote there. */
export interface LastWords {
  id: string;
  title: string;
  /** The newest message that the agent finished, when that was, and whether it says that all is done and nothing is needed. */
  said: { id: string; at: string; isDone: boolean } | null;
  /** In milliseconds, also when only T3's list says it. */
  wroteAt: number;
  /** A person went back in the thread. What its agent wrote after the first of these times, up to the second, no longer counts. */
  undone: { after: number; until: number };
  /** The person put the thread away in T3 for a while. */
  isSnoozed: boolean;
  isRunning: boolean;
}
/** The same for all of the person's own threads on one machine. */
export type MachineWords = Pick<MachineThreadList, 'environmentId' | 'label' | 'state' | 'arrived'> & { threads: LastWords[] };
const LIST_STATE: Record<HostStatus, ScanMachineState> = {
  online: 'read', connecting: 'sending', degraded: 'offline', compatibility: 'offline', sign_in: 'signed_out', disabled: 'off',
};
/** How far a machine's list is. While another route to it is still being tried, one that refused its session says nothing yet. */
export function listState({ host, status }: T3HostAdapter): ScanMachineState {
  const trying = status === 'sign_in' && host.routes.some((r) => r.health === 'unknown' || r.health === 'healthy');
  return trying ? 'sending' : LIST_STATE[status];
}
const active = new Set(['running', 'starting', 'preparing', 'waiting']);
/** The states of a run, and of a thread, that neither open nor close a card by themselves. */
const well = new Set([...active, 'queued', 'completed', 'idle']);
const link = (env: string, id: string) => 't3-thread://v2/' + env + '/' + id;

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
 * Whether a thread's conversation stays as it is when T3 sends this row in place of the last one. While
 * an agent works, a row comes with every step of it, and the thread's own stream says what a step changed.
 */
const sameConversation = (before: ShellThread, now: ShellThread) =>
  Boolean(now.activeRunId) && before.title === now.title && before.latestUserAuthoredMessageAt === now.latestUserAuthoredMessageAt &&
  isDeepStrictEqual(runOf(before), runOf(now));

/** What a thread's cards rest on, as far as T3 told of it. It stays the same while an agent only works. */
function restsOn(state: Thread | undefined): string | null {
  if (!state) return null;
  const { row, requests, evidence } = state;
  const last = evidence.marks.findLast((mark) => mark.forCards);
  return JSON.stringify([
    row.title, row.snoozedUntil, row.latestUserAuthoredMessageAt, row.pullRequests ?? [], [...requests.keys()],
    well.has(row.status) || [row.status, row.latestRunId],
    // An agent can ask before its run ends, and then the end says that nothing more follows.
    last && [last.id, last.updatedAt, last.agent && last.runId === (row.activeRunId ?? null)],
  ]);
}

/**
 * How far a thread's agent got: its last finished message, and the run it works in. Where a card is open any of it
 * may close that one, as an agent can take back in plain words what it asked.
 */
function gotTo(state: Thread | undefined): string {
  const last = state?.evidence.marks.findLast((mark) => mark.agent && !mark.streaming);
  return JSON.stringify([last?.id, last?.updatedAt, state?.row.activeRunId]);
}

/** Whether what T3 said may open or close a card of this computer, by what the thread's cards rested on `before`. */
function mayChangeCards(event: StreamEvent, before: string | null, state: Thread | undefined): ForCards {
  const certain = (is: unknown) => (is ? 'certain' : null);
  if (event.type === 'snapshot' || event.type === 'runtime-request.updated' || event.type === 'question.updated' ||
      event.type === 'approval.updated' || event.type === 'sign-in.updated' || event.type === 'sign-in.gone') return 'certain';
  if (event.type === 'approval-sibling.updated') {
    return certain(state && [...state.requests.keys()].some((id) => {
      const approval = state.approvals.get(id);
      return approval && matchesSibling(approval, event.item);
    }));
  }
  if (event.type === 'thread.removed') return certain(before !== null);
  if (event.type === 'run.updated' && !well.has(event.run.status)) return 'certain';
  // Something else than a message. Right after one, it can be the step by which the history reader takes that message
  // for sent. About a thread that nobody here knows, it can be anything.
  if (event.type === 'conversation.updated') return event.forCards ?? (state ? certain(state.evidence.marks.at(-1)?.forCards) : 'perhaps');
  return certain(restsOn(state) !== before);
}

/** Why the latest run failed, as a row of T3's list says it. An older T3 says nothing there, so what the thread itself said stays for that run. */
function whyIn(row: ShellThread, existing?: Thread): Why | null {
  if (row.status !== 'failed') return null;
  if (row.lastError === undefined) return existing && existing.row.latestRunId === row.latestRunId ? existing.why : null;
  return row.lastError ? { runId: row.latestRunId ?? null, reason: row.lastError, limitEndsAt: row.usageLimitResetAt ?? null } : null;
}

/** What still stands of what went wrong in a thread's runs. Only the last of it says why the latest one failed. */
const standing = (wrong: readonly Failure[]) => wrong.filter(({ stands }) => stands).slice(-20);

/**
 * Notes why a thread's latest run failed, now that the thread itself said how that run goes. As in T3's own list
 * that is the last thing that went wrong with the run itself. A step of it can go wrong too, such as a question
 * whose answer got lost, and the run goes on.
 */
function noteWhy(state: Thread, { id, status, rootNodeId }: Run) {
  if (state.row.latestRunId !== id) return;
  const own = state.wrong.findLast(({ runId, nodeId }) => runId === id && (!nodeId || nodeId === rootNodeId));
  state.why = status === 'failed' ? own ?? (state.why?.runId === id ? state.why : null) : null;
}

/**
 * Why a thread's latest run failed and what T3 does about it, or nothing when this T3 never says why. T3 names a
 * limit that is over by then too, which no longer says when the agent can go on.
 */
function failureOf({ row, why }: Thread): RunFailure | undefined {
  const its = why?.runId === (row.latestRunId ?? null) ? why : null;
  if (!its && row.lastError === undefined) return undefined;
  const recovery = row.limitRecovery?.runId === row.latestRunId && row.limitRecovery?.autoResume ? row.limitRecovery : null;
  const ends = recovery?.resetAt ?? its?.limitEndsAt;
  return { reason: its?.reason || null,
    ...(ends && time(ends) > time(row.latestRunCompletedAt) ? { limitEndsAt: ends, ...(recovery ? { goesOn: true } : {}) } : {}) };
}

/**
 * A thread as a row of T3's list leaves it. `sequence` is T3's number of a single row. A full list, which
 * starts every connection, comes without one and is the newest word on everything.
 */
function thread(listed: ShellThread, existing: Thread | undefined, ending: ThreadEvidence['ending'], sequence = Infinity): Thread {
  const said = sequence < Infinity && existing ? existing.said : { run: -Infinity, requests: -Infinity };
  const late = existing && sequence < said.run;
  const row = late ? { ...listed, ...runOf(existing.row) } : listed;
  // A request T3 said is no longer pending, or an older asking under the ID of a pending one, does not overwrite newer news.
  const named = row.pendingRuntimeRequest;
  const pending = named && !(existing && (isOver(existing, named) || isEarlierRequest(existing.requests.get(named.id), named))) ? named : null;
  // The thread list names one pending request at most. Without one, T3 says none is pending, unless the
  // thread itself has spoken of its requests since. A row that still names a finished or older one is older
  // news too, also from a T3 that sends no numbers.
  const older = sequence < said.requests || Boolean(named && !pending);
  const requests = pending || older ? new Map(existing?.requests) : new Map<string, Pending>();
  const requestsKnown = pending || older ? Boolean(existing?.requestsKnown && (!pending || requests.has(pending.id))) : true;
  const questions = existing?.questions ?? new Map<string, QuestionWords>();
  const lastRequestAt = existing?.lastRequestAt ?? new Map<string, number>();
  const rereadQuestions = existing?.rereadQuestions ?? new Set<string>();
  if (!pending && !older && existing) clearDroppedFresh(questions, existing.requests.keys());
  // The words of a form are not those of a later one under its ID. The thread itself brings them.
  if (pending) {
    advanceQuestion({ questions, lastRequestAt, rereadQuestions }, pending);
    requests.set(pending.id, pending);
  }
  if (pending && existing?.finished.delete(pending.id)) existing.again.add(pending.id);
  const evidence = existing?.evidence ?? { ...emptyEvidence(row.id), ending };
  if (row.latestVisibleMessage) noteMessage(evidence, row.latestVisibleMessage);
  const wroteBefore = evidence.humanAt;
  noteHuman(evidence, row.latestUserAuthoredMessageAt, row.updatedAt);
  const isUnseen = evidence.humanAt > wroteBefore && !isHere(evidence);
  const latestVisibleMessage = row.latestVisibleMessage ?? existing?.row.latestVisibleMessage;
  const behind = existing?.behind ?? new Set<string>();
  const isNews = !existing || !isDeepStrictEqual(runOf(existing.row), runOf(row));
  if (isNews && !active.has(row.status) && !row.latestVisibleMessage) behind.add(row.latestRunId || '');
  // The stream of one whose agent works begins with all that T3 holds of it.
  if (!existing && active.has(row.status)) behind.add('');
  const state: Thread = {
    row: { ...row, latestVisibleMessage }, requests, requestsKnown, lastRequestAt, finished: existing?.finished ?? new Map(),
    // An agent's thread comes in anew each time T3 waits for a person there.
    again: existing?.again ?? new Set(row.isAgents && pending ? [pending.id] : []),
    ends: existing?.ends ?? new Map(), questions, rereadQuestions, approvals: existing?.approvals ?? new Map(),
    actions: existing?.actions ?? new Map(),
    signIns: existing?.signIns ?? new Map(), readSignIns: existing?.readSignIns ?? new Set(),
    unnamedSignIns: existing?.unnamedSignIns ?? new Set(),
    queue: existing?.queue ?? new Set<string>(), takenBack: existing?.takenBack ?? new Set(), read: existing?.read ?? false,
    evidence, runStarts: existing?.runStarts ?? new Map(), runStates: existing?.runStates ?? new Map(), unbegun: existing?.unbegun ?? new Map(),
    // A full list has no number, and every read after it is newer.
    unseen: isUnseen ? { sequence: Number.isFinite(sequence) ? sequence : 0, since: Date.now() } : existing?.unseen ?? null,
    wrong: existing?.wrong ?? [], why: late ? existing.why : whyIn(row, existing), said, behind,
    waitsBehind: existing?.waitsBehind ?? null,
    news: existing && sequence < Infinity && sameConversation(existing.row, row) ? existing.news : ++lastNews,
  };
  noteRuns(state, [{ id: row.latestRunId, startedAt: row.latestRunStartedAt, status: row.status }]);
  return state;
}

/** Whether T3 said that a request is over. One with a later time under the same ID is a new one. */
const isOver = ({ finished }: Pick<Thread, 'finished'>, { id, createdAt }: Pick<Pending, 'id' | 'createdAt'>): boolean =>
  finished.has(id) && !(time(createdAt) > finished.get(id)!);

/** Whether a request is an older asking under the ID of a pending one. Each sign-in has an ID of its own. */
const isEarlierRequest = (existing: Pending | undefined, request: Pick<Pending, 'createdAt' | 'userOnly'>): boolean =>
  existing !== undefined && !existing.userOnly && !request.userOnly && time(existing.createdAt) > time(request.createdAt);

/** Drops same-item in-place rewording cache once its request leaves the pending set, while keeping words of a distinct turn item. */
function clearDroppedFresh(questions: Map<string, QuestionWords>, droppedIds: Iterable<string>) {
  for (const id of droppedIds) {
    const entry = questions.get(id);
    if (entry?.fresh && entry.fresh.itemId === entry.itemId) delete entry.fresh;
  }
}

/** Binds unattached live words or advances cached words when a pending request arrives, dropping stale words of earlier occurrences. */
function advanceQuestion(state: Pick<Thread, 'questions' | 'lastRequestAt' | 'rereadQuestions'>, request: Pending) {
  if (request.userOnly) return;
  const at = time(request.createdAt);
  const prev = state.lastRequestAt.get(request.id);
  const entry = state.questions.get(request.id);
  if (entry) {
    if (entry.at === null) {
      state.questions.set(request.id, { ...entry, at });
    } else if (at > entry.at) {
      if (entry.fresh) state.questions.set(request.id, { at, itemId: entry.fresh.itemId, fromRead: false, value: entry.fresh.value });
      else {
        state.questions.delete(request.id);
        if (!entry.fromRead && request.kind === 'user_input') state.rereadQuestions.add(request.id);
      }
    }
  }
  if (prev === undefined || at > prev) state.lastRequestAt.set(request.id, at);
}

/** Takes in that T3 waits for a request, which can have the ID of one that was over. */
function waitFor(state: Thread, request: Pending) {
  const before = state.requests.get(request.id);
  if (isEarlierRequest(before, request)) return;
  advanceQuestion(state, request);
  if (state.finished.delete(request.id)) state.again.add(request.id);
  state.requests.set(request.id, request);
}

/** How many recent sibling action entries a thread keeps for pairing with pending approvals. */
const ACTION_LIMIT = 64;

/** Takes in which words an approval has. That tells afterwards what an answer was for. */
function hearApproval(state: Thread, item: ApprovalItem) {
  state.approvals.set(item.requestId, item);
}

/** Takes in a sibling tool/action entry (no plaintext), returning whether it matches a pending approval on this thread. */
function hearAction(state: Thread, item: ActionItem): boolean {
  state.actions.delete(item.id);
  state.actions.set(item.id, item);
  while (state.actions.size > ACTION_LIMIT) state.actions.delete(state.actions.keys().next().value!);
  return [...state.requests.keys()].some((id) => {
    const approval = state.approvals.get(id);
    return approval !== undefined && matchesSibling(approval, item);
  });
}

/** The newest sibling tool/action entry matching an approval in the same turn, or null. */
function findAction(state: Thread, approval: ApprovalItem): ActionItem | null {
  if (!approval.nativeId) return null;
  let found: ActionItem | null = null;
  for (const action of state.actions.values()) if (matchesSibling(approval, action)) found = action;
  return found;
}

/** Question entry statuses that say the form is already over. */
const OVER_QUESTION = new Set(['completed', 'cancelled', 'failed', 'expired', 'resolved', 'dismissed', 'denied']);
/** Whether a question entry says the form is already over. */
const isEndedQuestion = ({ status, answers }: Pick<QuestionItem, 'status' | 'answers'>): boolean =>
  Boolean(answers) || (status !== null && status !== undefined && OVER_QUESTION.has(status));

/** Takes in the words of a question. Once it is over, nobody needs them any more. */
function hear(state: Thread, item: QuestionItem, isLive = false, requestAt: number | null = null) {
  const { id, requestId, questions } = item;
  const existing = state.questions.get(requestId);
  if (isEndedQuestion(item)) {
    if (isLive) {
      if (existing?.fresh && existing.fresh.itemId !== id) {
        state.questions.set(requestId, { at: null, itemId: existing.fresh.itemId, fromRead: false, value: existing.fresh.value });
      } else state.questions.delete(requestId);
    } else if (state.finished.has(requestId) && existing && (requestAt === null || existing.at === null || existing.at <= requestAt)) {
      state.questions.delete(requestId);
    }
    return;
  }
  const kept = questions && keep(requestId, id, questions);
  if (!isLive) {
    if (requestAt === null) return;
    if (state.finished.has(requestId) && !(requestAt > state.finished.get(requestId)!)) {
      if (existing && (existing.at === null || existing.at <= requestAt)) state.questions.delete(requestId);
      return;
    }
    if (existing && existing.at !== null && requestAt < existing.at) return;
    const keepFresh = existing && existing.at === requestAt && existing.fresh && existing.fresh.itemId !== id ? existing.fresh : undefined;
    state.questions.set(requestId, { at: requestAt, itemId: id, fromRead: true, value: kept, ...(keepFresh ? { fresh: keepFresh } : {}) });
    state.rereadQuestions.delete(requestId);
    return;
  }
  const pending = state.requests.get(requestId);
  const pendingAt = pending && !pending.userOnly ? time(pending.createdAt) : null;
  if (pendingAt !== null) {
    if (!existing || existing.at === null || existing.at < pendingAt) {
      state.questions.set(requestId, { at: pendingAt, itemId: id, fromRead: false, value: kept });
    } else if (existing.at === pendingAt) {
      if (existing.itemId === id && isDeepStrictEqual(existing.value, kept)) return;
      if (existing.itemId !== id) state.questions.set(requestId, { ...existing, fresh: { itemId: id, value: kept } });
      else state.questions.set(requestId, { at: pendingAt, itemId: id, fromRead: false, value: kept, fresh: { itemId: id, value: kept } });
    }
    return;
  }
  if (existing && existing.at !== null) {
    if (existing.itemId === id && isDeepStrictEqual(existing.value, kept)) return;
    state.questions.set(requestId, { ...existing, fresh: { itemId: id, value: kept } });
  } else {
    state.questions.set(requestId, { at: null, itemId: id, fromRead: false, value: kept });
  }
}

/** A sign-in as T3's list names it, and how it stands. */
const asRequest = ({ id, askedAt, state, endedAt }: SignIn): RuntimeRequest => (
  { id, kind: 'user_input', createdAt: askedAt, userOnly: true, status: state, resolvedAt: endedAt });

/** The same for one that T3 has no more. */
const asGone = (id: string): RuntimeRequest => ({ id, kind: 'user_input', createdAt: '', userOnly: true, status: 'gone', resolvedAt: null });

/** Takes in what a sign-in asks for, or how it ended. T3 waits for one as long as the run is at work that asks for it. */
function hearSignIn(state: Thread, signIn: SignIn) {
  const { id, kind, runId } = signIn;
  state.readSignIns.add(id);
  if (signIn.state !== 'pending') close(state, asRequest(signIn));
  else if (!state.finished.has(id)) {
    state.signIns.set(id, signIn);
    if (kind === 'secret' && runId && active.has(state.runStates.get(runId) ?? '')) state.requests.set(id, asRequest(signIn));
  }
}

/**
 * Whether a sign-in with a card can wait although T3 does not name it. T3's list names one request of a thread at most, so
 * while it names another one only the entry says how this one stands. T3 is asked for it when it has not said so yet.
 */
function canWaitUnnamed({ requests, finished, signIns, readSignIns, unnamedSignIns }: Thread, { askId, content }: StoredAsk): boolean {
  if (content.signIn === undefined || finished.has(askId) || !requests.size) return false;
  if (!readSignIns.has(askId)) unnamedSignIns.add(askId);
  const known = signIns.get(askId);
  // One that an agent at work waits for is among the requests as soon as T3 has said what it asks.
  return known ? known.kind === 'machine' : unnamedSignIns.has(askId);
}

/** Takes in that a question, an approval or a sign-in no longer waits, and how it ended. */
function close(state: Thread, request: RuntimeRequest, isLive = false) {
  const pending = state.requests.get(request.id);
  const isSignIn = Boolean(request.userOnly || pending?.userOnly || state.signIns.has(request.id));
  // A sign-in never comes again under its ID, and T3's list can give it another time than its entry does.
  const at = isSignIn ? Infinity : time(request.createdAt);
  if (!isLive && (isEarlierRequest(pending, request) || at < (state.finished.get(request.id) ?? -Infinity))) return;
  state.requests.delete(request.id);
  const existingWords = state.questions.get(request.id);
  if (existingWords?.fresh && existingWords.fresh.itemId !== existingWords.itemId) {
    state.questions.set(request.id, { at: null, itemId: existingWords.fresh.itemId, fromRead: false, value: existingWords.fresh.value });
  } else state.questions.delete(request.id);
  state.rereadQuestions.delete(request.id);
  state.signIns.delete(request.id);
  const closedAt = isLive ? Math.max(state.finished.get(request.id) ?? -Infinity, time(pending?.createdAt), at) : at;
  state.finished.set(request.id, closedAt);
  if (!isSignIn && Number.isFinite(closedAt) && closedAt > (state.lastRequestAt.get(request.id) ?? -Infinity)) {
    state.lastRequestAt.set(request.id, closedAt);
  }
  state.again.delete(request.id);
  state.ends.set(request.id, { end: request, isLive });
  if (request.kind === 'user_input' && request.status === 'resolved') {
    state.evidence.formAt = Math.max(state.evidence.formAt, time(request.resolvedAt));
  }
}

/**
 * Applies one event. Returns the threads whose asks need another look, whether the event was a full
 * read from T3 at least as new as everything already known about the thread, and for a read, its
 * messages oldest first in T3's own order, before any were dropped to the size limit.
 */
function reduce(host: Host, event: StreamEvent): { ids: string[]; fresh: boolean; window?: MessageMark[] } {
  const touched = (ids: string[]) => ({ ids, fresh: false });
  switch (event.type) {
    case 'catalog':
      Object.assign(host, { providers: event.providers, plans: event.plans ?? host.plans, plansAt: host.heardAt });
      return touched([...host.threads.values()].filter((t) => t.requests.size > 0).map((t) => t.row.id));
    case 'settings': host.settings = event.settings; return touched([]);
    case 'projects': host.projects = new Map(event.projects.map((project) => [project.id, project])); return touched([]);
    case 'project.updated': host.projects.set(event.project.id, event.project); return touched([]);
    case 'project.removed': host.projects.delete(event.projectId); return touched([]);
  }
  if (event.type === 'snapshot') {
    // A thread listed in a row that could not be read stays as it was.
    const unread = new Set(event.unread);
    const kept = [...host.threads].filter(([id]) => unread.has(id));
    // The whole list is the newest word. A request that it names waits again, also one that was over before the
    // connection went away. What was said while it was away may never arrive.
    for (const { id, pendingRuntimeRequest: named, updatedAt } of event.threads) {
      const known = host.threads.get(id);
      if (named && known?.finished.delete(named.id)) known.again.add(named.id);
      if (known && time(updatedAt) > known.evidence.listedAt) noteGap(known.evidence);
      // A sign-in can have ended meanwhile, and the list never says so of one while the thread waits for something else.
      known?.readSignIns.clear();
    }
    host.threads = new Map([...kept, ...event.threads.map((row) =>
      [row.id, { ...thread(row, host.threads.get(row.id), host.ending(row.id)), read: false }] as const)]);
    return touched(event.threads.map((row) => row.id));
  }
  if (event.type === 'thread.removed') { host.threads.delete(event.threadId); return touched([event.threadId]); }
  if (event.type === 'thread.updated') {
    host.threads.set(event.thread.id, thread(event.thread, host.threads.get(event.thread.id), host.ending(event.thread.id), event.sequence));
    return touched([event.thread.id]);
  }
  if (!event.threadId) {
    for (const state of host.threads.values()) state.news = ++lastNews;
    return touched([]);
  }
  const state = host.threads.get(event.threadId);
  if (!state) return touched([]);
  const { row, queue, said } = state;
  if (event.type === 'failure.updated') {
    // Whether that is why its run failed shows once the run is over.
    state.wrong = standing([...state.wrong.filter(({ id }) => id !== event.failure.id), event.failure]);
    return touched([]);
  }
  if (event.type === 'approval-sibling.updated') {
    return touched(hearAction(state, event.item) ? [event.threadId] : []);
  }
  state.news = ++lastNews;
  if (event.type === 'conversation.updated') return touched([]);
  if (event.type === 'projection') {
    const { projection } = event;
    said.requests = event.sequence ?? said.requests;
    if (projection.turnItems) state.wrong = standing(projection.turnItems.wrong);
    const end = newestOf(projection.messages);
    // A read T3 answered before later news reached this inbox only adds to what is known: it never
    // drops a request, a queued run or a message that arrived since.
    const late = end < Math.max(newestOf(state.evidence.marks), time(row.latestVisibleMessage?.updatedAt));
    // Nor does what it says of an approval tell anything of a later one under the same ID. Each sign-in has its own ID.
    const isBefore = (r: RuntimeRequest) => isEarlierRequest(state.requests.get(r.id), r);
    if (!late) {
      const listed = new Set(projection.runtimeRequests.filter((r) => !isBefore(r)).map((r) => r.id));
      const dropped = [...state.requests.keys()].filter((id) => !listed.has(id) && !state.requests.get(id)!.userOnly && !(time(state.requests.get(id)!.createdAt) > end));
      clearDroppedFresh(state.questions, dropped);
      // A request raised after the newest message the read holds is newer than the read. A sign-in is not among them.
      state.requests = new Map([...state.requests].filter(([id, r]) => r.userOnly || (!listed.has(id) && time(r.createdAt) > end)));
      state.requestsKnown = true;
      state.queue = new Set(projection.runs.filter((r) => r.status === 'queued' && !isHeld(r)).map((r) => r.id));
      // The run the row calls active has ended, which T3 may have said in a row that could not be read.
      const ended = projection.runs.find((r) => r.id === row.activeRunId && r.status !== 'queued' && !active.has(r.status));
      if (ended) {
        // Its latest run is the one that is active now, or else the one that started last.
        const began = (r: Run) => (active.has(r.status) ? Infinity : r.status === 'queued' ? -Infinity : time(r.startedAt));
        const latest = projection.runs.reduce((a, b) => (began(b) > began(a) ? b : a), ended);
        setRun(row, latest);
        noteWhy(state, latest);
        // Only T3's list says whether a run that began since counts as the latest, so its next row does.
        if (latest === ended) said.run = event.sequence ?? said.run;
      }
    }
    for (const request of projection.runtimeRequests) {
      if (isBefore(request)) continue;
      if (request.status !== 'pending') close(state, request);
      else if (!isOver(state, request)) waitFor(state, request);
    }
    // The words that came with an earlier one are not those of the later one either.
    const passed = new Set(projection.runtimeRequests.filter(isBefore).map((r) => r.id));
    const reqAt = new Map(projection.runtimeRequests.filter((r) => !isBefore(r)).map((r) => [r.id, time(r.createdAt)]));
    for (const item of projection.turnItems?.questions ?? []) {
      if (passed.has(item.requestId)) continue;
      const current = state.requests.get(item.requestId);
      const itemAt = reqAt.get(item.requestId)
        ?? (current && !current.userOnly && !late && (end === -Infinity || time(current.createdAt) <= end) ? time(current.createdAt) : null);
      if (itemAt !== null) hear(state, item, false, itemAt);
    }
    for (const item of projection.turnItems?.actions ?? []) hearAction(state, item);
    for (const item of projection.turnItems?.approvals ?? []) if (!passed.has(item.requestId)) hearApproval(state, item);
    // When a run started does not change, so even a late read says it. Nor does a run come back once it was taken back.
    const older = late || (event.sequence ?? Infinity) < said.run;
    noteRuns(state, projection.runs, older);
    if (!older) {
      // What waited and is not listed any more says nothing of itself.
      const all = new Set(projection.runs.map((r) => r.id));
      for (const [id, how] of state.unbegun) if (how === 'waits' && !all.has(id)) state.unbegun.delete(id);
      for (const run of projection.runs) noteBegun(state, run);
    }
    if (!late && (event.sequence ?? Infinity) >= (state.unseen?.sequence ?? 0)) state.unseen = null;
    for (const id of projection.runs.flatMap(takenBackBy)) state.takenBack.add(id);
    for (const item of projection.turnItems?.signIns ?? []) hearSignIn(state, item);
    state.read = true;
    // T3 lists every run that goes on. One that it leaves out ended while nobody listened, and nothing else says so.
    const listed = new Set(projection.runs.map((r) => r.id));
    if (!older) for (const [id, status] of state.runStates) if ((active.has(status) || status === 'queued') && !listed.has(id)) state.runStates.set(id, OVER);
    state.behind.clear();
    const { messages, marks } = noteRead(state.evidence, projection);
    const latest = messages.at(-1);
    if (latest && latest.updatedAt >= (row.latestVisibleMessage?.updatedAt ?? '')) row.latestVisibleMessage = latest;
    return { ids: [event.threadId], fresh: !late && messages.length > 0, window: finishedInTurn(marks) };
  } else if (event.type === 'runtime-request.updated') {
    said.requests = event.sequence ?? said.requests;
    if (event.request.status === 'pending') {
      // What a thread itself sends comes in T3's order. An approval that was given waits again under its ID when the
      // agent needs a yes to its next step.
      waitFor(state, event.request);
    } else close(state, event.request, true);
  } else if (event.type === 'question.updated') {
    hear(state, event.item, true);
  } else if (event.type === 'approval.updated') {
    hearApproval(state, event.item);
  } else if (event.type === 'sign-in.updated') {
    said.requests = event.sequence ?? said.requests;
    hearSignIn(state, event.item);
  } else if (event.type === 'sign-in.gone') {
    close(state, asGone(event.id), true);
  } else if (event.type === 'message.updated') {
    noteMessage(state.evidence, event.message);
    if (event.message.updatedAt >= (row.latestVisibleMessage?.updatedAt ?? '')) {
      row.latestVisibleMessage = event.message;
      row.updatedAt = event.message.updatedAt;
    }
  } else if (event.type === 'queue.updated') {
    if (isHeld(event.run)) queue.delete(event.run.id);
    else queue.add(event.run.id);
    noteRuns(state, [event.run]);
    noteBegun(state, event.run);
  } else {
    queue.delete(event.run.id);
    for (const id of takenBackBy(event.run)) state.takenBack.add(id);
    // The thread itself says so after all that was written in the run.
    state.behind.delete(event.run.id);
    if (active.has(event.run.status) || row.activeRunId === event.run.id) {
      setRun(row, event.run);
      said.run = event.sequence ?? said.run;
    }
    noteWhy(state, event.run);
    // Only once the row names its active run, so a full cache never drops that run's start.
    noteRuns(state, [event.run]);
    noteBegun(state, event.run);
  }
  if ('run' in event && event.run.userMessageId) noteStarters(state.evidence, [event.run]);
  return touched([event.threadId]);
}

/** The thread an event is about, when it is about one. */
export const threadOf = (event: StreamEvent | undefined) =>
  (!event ? undefined : 'threadId' in event ? event.threadId : event.type === 'thread.updated' ? event.thread.id : undefined);

/** The card's `metadata.environment`, as the shared `EnvironmentSource` describes it. */
function tags(adapter: T3HostAdapter): Omit<EnvironmentSource, 'threadId' | 'request' | 'signIn' | 'askId' | 'runId'> {
  const { host, status } = adapter;
  return { environmentId: host.id, environmentName: host.name, environmentKind: host.kind,
    activeRoute: host.activeRoute, stale: status !== 'online' && status !== 'compatibility', linkOut: host.linkOut,
    ...(adapter.canReply ? {} : { readOnly: true }) };
}

/** How a thread stands that this app started on a machine. */
export interface StartedThread {
  machine: ReturnType<typeof tags>;
  title: string | null;
  /** Whether T3 has it. Null while nobody can say: the machine is away, or has not sent its list yet. */
  there: boolean | null;
  /** The last run of its agent, and what T3 calls it. */
  run: 'none' | 'works' | 'failed' | 'over';
  runId: string | null;
}

/** The run that wrote a message: the one it names, or else the last one that had started by then. */
function runOfMark(state: Thread, mark: MessageMark): RunRef {
  if (mark.runId) return resolveRun({ id: mark.runId, startedAt: null }, runList(state));
  const latest = latestRun(state);
  if (onRun(mark, latest)) return latest;
  return runList(state).filter((run) => time(run.startedAt) <= mark.at)
    .reduce<RunRef>((last, { id, startedAt = null }) => (time(startedAt) >= time(last.startedAt) ? { id, startedAt } : last), { id: null, startedAt: null });
}

/**
 * Whether a report that says FAILED is left to its run. An agent can write one on a run that T3 says ended
 * well, and then it asks like any other closing block. Until T3 says how its run ended, it may still call it
 * failed. Once T3 does, the report is that failure's, and it is over with it when a later run ends well.
 */
function leftToRun(state: Thread, report: MessageMark): boolean {
  const { row, runStates } = state;
  if (row.status === 'failed') return true;
  const status = onRun(report, latestRun(state)) ? row.status : runStates.get(runOfMark(state, report).id ?? '');
  return status === 'failed' || active.has(status ?? '');
}

/**
 * What T3 says of how the run of a message goes, or how it ended. While the agent works, a run it says nothing of has
 * only begun. One whose last messages may still be on their way is not over yet.
 */
function runStatus(state: Thread, mark: MessageMark): string | undefined {
  const isLatest = onRun(mark, latestRun(state));
  const id = (isLatest ? state.row.latestRunId : runOfMark(state, mark).id) || '';
  if (state.behind.has(id)) return 'running';
  return isLatest ? state.row.status : state.runStates.get(id) ?? (atWork(state) ? 'running' : undefined);
}

/**
 * The asks a thread waits on now, from what T3 has sent. In an agent's thread only T3 itself asks a person.
 * `isInFront` says of an ask whether others wait behind its card, `onWords` what the person's words are for it, and `isKept`
 * whether they moved it to another day.
 */
function liveAsks(adapter: T3HostAdapter, providers: readonly Provider[], state: Thread, repeats: ReadonlyMap<MessageMark, boolean>,
  isInFront: (id: string, newer?: AskInput) => boolean,
  onWords: (ask: AskInput) => Weighed, isKept: (ask: AskInput) => boolean, extraAsides: (ask: AskInput) => readonly Aside[] = () => []): AskInput[] {
  const { row } = state;
  const environmentId = adapter.host.id;
  const make = (kind: AskInput['kind'], askId: string, askAt: string, content: Omit<AskContent, 'threadTitle' | 'title'>) => ({
    id: scoped(environmentId, row.id) + '/' + askId, environmentId, nativeThreadId: row.id, askId, kind, askAt,
    content: { ...content, title: row.title, threadTitle: row.title },
  });
  const asks: AskInput[] = [...state.requests.values()].map((request) => {
    const inAgents = row.isAgents ? { inAgents: true } : {};
    if (isT3ApprovalKind(request.kind)) {
      const { id: requestId } = request;
      const entry = state.approvals.get(requestId);
      const action = entry ? findAction(state, entry) : null;
      const driver = entry?.driver ?? providers.find((one) => one.instanceId === row.providerInstanceId)?.driver ?? null;
      const kind = resolvedApprovalKind(request.kind, driver, action?.type ?? null);
      const requestVersion = entry?.version ?? null;
      const version = requestVersion ? combineApprovalVersion(requestVersion, action?.version ?? null) : null;
      const waitsForAction = request.kind === 'command' && !action && (!entry || !driver || isClaudeDriver(driver) || Boolean(entry.nativeId));
      const summary = approvalLine(kind);
      return make('request', requestId, request.createdAt, { cardKind: 'auth_grant', summary, body: summary, items: [], priority: 'high',
        approval: { requestId, kind, itemId: entry?.id ?? null, siblingId: action?.id ?? null, requestVersion, version },
        ...(waitsForAction ? { waitsForAction: true } : {}), ...inAgents });
    }
    const signIn = state.signIns.get(request.id);
    if (signIn) {
      const { id, kind, label } = signIn;
      const summary = signInLine(signIn);
      return make('request', id, request.createdAt, { cardKind: 'auth_grant', summary, body: summary, items: [], priority: 'urgent',
        signIn: { id, kind, label }, ...inAgents });
    }
    const shared: Pick<AskContent, 'cardKind' | 'items' | 'priority' | 'inAgents'> = { cardKind: 'decision', items: [], priority: 'high', ...inAgents };
    if (request.kind !== 'user_input') {
      const summary = 'Review ' + request.kind.replaceAll('_', ' ') + ' in T3';
      return make('request', request.id, request.createdAt, { ...shared, summary, body: summary });
    }
    const entry = state.questions.get(request.id);
    const question = entry && entry.at === time(request.createdAt) ? entry.value : null;
    return make('request', request.id, request.createdAt, { ...shared, ...(request.userOnly ? { signIn: null } : { question }),
      summary: question ? headline(question.questions) : UNREAD_QUESTION, body: question ? questionsText(question.questions) : UNREAD_QUESTION });
  });
  if (row.isAgents) return asks;
  // Closing lines and a failed run wait behind what T3 asks itself. `settle` says what a question in plain words waits for.
  const isAsking = asks.some((ask) => isInFront(ask.id, ask));
  const last = latestClosing(state.evidence);
  const run = latestRun(state);
  // The run that began last. While a message waits, the latest run is the one it will begin.
  const begun = Math.max(...[run, ...runList(state)].map(({ startedAt }) => time(startedAt)));
  /** How far the agent went on after a message, also in a run begun since in which it says nothing, and when it wrote it. */
  const wrote = (mark: MessageMark) => ({ writtenAt: mark.writtenAt,
    buriedTurns: state.evidence.marks.slice(state.evidence.marks.indexOf(mark) + 1).filter((m) => m.agent && !m.streaming).length
      || Number(begun > mark.at) });
  const failure = row.status === 'failed' ? failureOf(state) : undefined;
  /** What the agent stopped for last, which is what its run ended with. */
  const asking = newestAsking(state.evidence);
  const isLeft = (mark: MessageMark) => mark.closing!.state === 'FAILED' && leftToRun(state, mark);
  /** What the closing lines of a message ask. */
  const askOfLines = (mark: MessageMark): AskInput => {
    const { state: word, items } = mark.closing!;
    const saysFailed = word === 'FAILED';
    // Its run tells two failures in the same words apart.
    const itsRun = saysFailed ? runOfMark(state, mark) : null;
    const summary = items[0]?.ask ?? 'Reply requested';
    return make('closing', mark.id, mark.finishedAt, {
      cardKind: saysFailed ? 'failed_run' : 'decision', summary, body: mark.text || summary, items,
      priority: 'high', ...wrote(mark),
      ...(itsRun ? { runId: itsRun.id, runStartedAt: itsRun.startedAt } : {}),
      // The run ended with this ask and failed. One card says both.
      ...(mark === asking && row.status === 'failed' && onRun(mark, run)
        ? { runFailed: true, runId: run.id, runStartedAt: run.startedAt, failure } : {}),
    });
  };
  const weigh = (ask: AskInput) => ({ asides: [...onWords(ask).asides, ...extraAsides(ask)], stays: isKept(ask) });
  // A report that is left to its run has no card that the person's words could be for.
  const [closing = null, before = null] = isAsking ? [] : openClosingAsks(state.evidence, (mark) => (isLeft(mark) ? {} : weigh(askOfLines(mark))));
  if (closing && !isLeft(closing)) asks.push(askOfLines(closing));
  // The agent went on after a question it left open, and a later run failed: that is news of its own. So is a message of the
  // person that never got to the agent, because its run failed at the start, or a failed run that surely began after the ask.
  const closingRun = closing ? runOfMark(state, closing) : null;
  const newerRun = closing && !onRun(closing, run) && !state.behind.has(run.id || '') && !state.behind.has('') && (
    (run.startedAt !== null && time(run.startedAt) > closing.at) ||
    Boolean(run.id && closingRun?.id && run.id !== closingRun.id &&
      (!run.startedAt || time(run.startedAt) >= time(closing.writtenAt) ||
        (closingRun.startedAt !== null && time(run.startedAt) > time(closingRun.startedAt))))
  );
  const wentOn = closing && ((closing !== last && !onRun(closing, run)) || newerRun || state.unbegun.get(run.id ?? '') === 'never');
  if (row.status === 'failed' && !isAsking && (asks.length === state.requests.size || wentOn)) {
    // The agent's own FAILED report on this run is the card this device's reader files, under the
    // message's ID. Using that ID here lets this device's store recognise the same ask in any state.
    // A report is on the run when both name it, or else when it was written since the run started,
    // which T3's run list says when the thread list gives only the run's ID. Until then, a report
    // that names no run is on none, and the run has its placeholder.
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
    // the store sets aside when another run holds it. Without one the card says that the run stopped and
    // why. Nothing else that was said in the thread is about that, such as the task a person gave.
    const words = report ?? (untied ? last : null);
    const alone = stopped(failure);
    // A placeholder's ID keeps what the thread list named, so it stays one card while T3's run list
    // fills in the rest. Only its content names the run, and no code reads a run out of the ID.
    asks.push(make('failed', report ? report.id : 'failed:' + (row.latestRunId || row.latestRunStartedAt || 'run'),
      report ? report.finishedAt : row.latestRunCompletedAt ?? row.updatedAt, {
        cardKind: 'failed_run', summary: words?.closing?.items[0]?.ask ?? alone.summary, body: words?.text ?? alone.body, items: [],
        priority: 'urgent', runId: own.id, runStartedAt: own.startedAt, runEndedAt: row.latestRunCompletedAt ?? null, failure,
        ...(untied ? { untiedReport: untied } : {}),
        ...(words ? wrote(words) : {}),
      }));
  }
  // The question that waits beside a failure which asks for nothing.
  if (before) asks.push(askOfLines(before));
  // A repeat continues an existing card even while a new question waits behind an approval.
  for (const [repeat, seen] of repeats) {
    if (isLeft(repeat)) continue;
    const known = asks.find((ask) => ask.askId === repeat.id);
    const again = known ?? askOfLines(repeat);
    if (seen) again.content.quietDiscovery = true;
    if (!known && isKept(again)) asks.push(again);
  }
  // What the agent went on after before a person first connected this machine is old, and closes by the old rule.
  const { doneRuleFrom = Infinity } = state.evidence;
  const connectedAt = time(adapter.host.firstAddedAt ?? adapter.host.addedAt);
  const since = { ...state.evidence, doneRuleFrom: Math.max(doneRuleFrom, connectedAt) };
  const beside: MessageMark[] = [];
  const question = openPlainAsk(since, beside);
  const extra = openPlainAsk(since, undefined, true);
  if (extra) beside.push(extra);
  for (const point of question ? [question, ...beside] : beside) {
    const { ask: summary, offer } = point.plain!;
    asks.push(make('plain', point.id, point.finishedAt, {
      cardKind: 'decision', summary, body: point.text || summary, items: [], priority: 'high', runId: point.runId, ...wrote(point),
      // Versions before agentTurn recognise handed as a question that stands beside the others.
      ...(point === extra ? { agentTurn: true, handed: true } : point.handed && { handed: true }),
      ...(since.plainKinds?.get(point.id) === 'reminded' && { reminded: true }),
      ...(offer ? { offer } : {}),
    }));
  }
  // These wait beside whatever the agent stopped for. Which card shows a question that two of them ask, the cards say.
  const inPassing = (mark: MessageMark): AskInput => {
    const { items } = mark.closing!;
    return make(mark.passing!, mark.id, mark.finishedAt, { cardKind: 'decision', summary: items[0].ask, body: mark.text!, items,
      priority: mark.passing === 'report' ? 'normal' : 'low', ...wrote(mark) });
  };
  const passing = openInPassing(since, (mark) => weigh(inPassing(mark)));
  const waitsBefore = closing && saysNothingNew(closing.closing) && [question, ...passing].some((mark) => mark && mark.at < closing.at);
  return [...asks.filter(({ askId }) => !waitsBefore || askId !== closing.id), ...passing.map(inPassing)];
}

/** How old a question in plain words may be when Dusk first reads its machine. Older ones have waited too long to be news. */
const PLAIN_MS = 3 * 86_400_000;
/** A point from a reading stands on its own. Each of the other two kinds keeps only its newest question. */
const replacesPlain = (ask: AskInput) => ask.kind === 'plain' && (ask.content.agentTurn || !ask.content.handed);
const ordinaryPlain = (ask: AskInput) => replacesPlain(ask) && !ask.content.agentTurn;
/** Of two such questions in a thread, the one it waits on first: the newer one, and an offer only while nothing is asked. */
const firstPlain = (a: Pick<AskInput, 'askAt' | 'content'>, b: Pick<AskInput, 'askAt' | 'content'>) =>
  Number(Boolean(a.content.offer)) - Number(Boolean(b.content.offer))
  || time(b.content.writtenAt ?? b.askAt) - time(a.content.writtenAt ?? a.askAt);

/** When the kit was last seen on this computer, by the name it is kept under, and how often that is noted. */
const KIT_SEEN = 'plain_questions_kit_seen';
const KIT_NOTED_MS = 5 * 60_000;
/** How long it has to be gone. An update of it can take its folder away for a moment. */
const KIT_GONE_MS = 10 * 60_000;

/**
 * How long a machine must have refused its pairing before that alerts. Sooner, another address of it may still be
 * tried, and Dusk may renew the pairing by itself: this device's own, at most once in five minutes.
 */
const REFUSED_MS = 6 * 60_000;

function signInCard(config: RuntimeConfig, adapter: T3HostAdapter): InboxCard {
  const title = `Connect ${adapter.host.name} again`;
  const line = `T3 there no longer lets ${BRAND.name} in, so nothing new comes in from it.`;
  const alert: AlertInfo = { fix: { text: 'Connect it again', to: 'connections' }, since: null };
  const id = '@signin/' + adapter.host.id;
  // Stored with the machine, so each pairing that ends alerts once, also over a restart.
  const since = adapter.host.refusedAt ?? adapter.host.addedAt;
  return {
    ...tags(adapter), id, fingerprint: id, threadId: null, threadTitle: null, threadLink: null,
    source: 't3', sourceRef: id, sender: adapter.host.name, channel: 'T3 Thread', kind: 'auth_grant',
    title, summary: line, body: line, workspace: classifyWorkspace(config, ''), priority: 'urgent',
    basePriority: 'urgent', score: 116, status: 'open', recommendedDefault: null, defaultDeadlinePkt: null,
    reversibleDefault: false, items: [], askCreatedAt: since, updatedAt: since,
    buriedTurns: 0, appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    metadata: { environment: { ...tags(adapter), request: false, signIn: true }, alert },
  };
}

/** The ask a card of this computer shows: the message that asked, or the question or approval T3 waits on. */
function askOf(card: InboxCard): string | null {
  const request = card.metadata?.t3RuntimeRequest as { requestId?: unknown } | undefined;
  return card.askMessageId ?? (typeof request?.requestId === 'string' ? request.requestId : signInOf(card)?.id ?? null);
}

/** Whether a snooze that T3 ends then still lasts. */
const lasts = (snoozedUntil: string | null | undefined) => time(snoozedUntil) > Date.now();
/** How long T3 can take to write a message that it was sent, such as after a while in which it did not answer. */
const TAKEN_LATE_MS = 3_600_000;
/** How many removed threads keep their group on record, so news of their removal can be filtered. */
const REMOVED_LIMIT = 1000;

/** Reads never await network I/O. Each socket publishes independently, including during recovery. */
export class EnvironmentAggregator {
  private hosts = new Map<string, Host>();
  private readonly cards: LinkedCards;
  private readonly drafts: LinkedDrafts;
  /** The group each removed thread stood in, by thread key, newest last. */
  private removed = new Map<string, string | null>();
  /** Called with the card of each new ask. */
  onOpened?: (card: InboxCard) => void;
  /** Called in its place with all the cards that a machine brings as it is back. */
  onReturned?: (cards: InboxCard[]) => void;
  /** Called at once with each of them, before `onReturned` tells of them. */
  onHeld?: (card: InboxCard) => void;
  /** Those of a machine from before this start that nothing told of yet. */
  untold?: (environmentId: string) => readonly InboxCard[];
  /** Called when cards changed with no news from a machine, so the inbox is sent again. */
  onChanged?: () => void;
  /** Hears how the T3 of each machine sees the pull requests on its threads. */
  onWork?: () => void;
  pulls?: Pick<KnownPulls, 'hear' | 'forget'>;
  /** Called when T3 no longer waits for an answer to a question and did not say how that ended. */
  onUnclear?: (environmentId: string, threadId: string, requestId: string, itemId: string | null, askAt: string) => void;
  /** Called when a form advanced under the same ID after ambiguous live words, so the current form is read from T3. */
  onReread?: (environmentId: string, threadId: string) => void;
  /** Called for a sign-in of which T3 named only the ID, to hear what it asks for or how it ended. Fails when T3 did not say. */
  onUnread?: (environmentId: string, threadId: string, signInId: string) => Promise<unknown>;
  /** Files again the asks that wait for the history reader. */
  private later?: NodeJS.Timeout;

  private readonly kit: LanesAdapter;
  /** When it was last seen, in milliseconds, once that was asked, and when that was last noted. */
  private kitSeen: number | null = null;
  private kitNoted = -Infinity;
  /** Whether questions in plain words were left to the kit when that was last looked at. */
  private leftToKit = false;

  constructor(
    private readonly config: RuntimeConfig, private readonly asks: EnvironmentAskStore, private readonly store: Store,
    /** Says in which group each thread stands, by the list as it is when it is called. */
    private readonly groups: () => GroupOf = () => () => null,
    /** Reads what the person writes to their agents. Without it the rules on words decide alone. */
    private readonly answers: AnswerReader | null = null
  ) {
    this.kit = createLanesAdapter(config);
    this.cards = new LinkedCards(config, store, asks, (id) => this.hosts.get(id)?.adapter.host, (ask) => {
      const state = this.hosts.get(ask.environmentId)?.threads.get(ask.nativeThreadId);
      return state ? runList(state) : [];
    }, (ask) => this.reopen(ask), ({ environmentId, nativeThreadId }) => this.evidenceOf(environmentId, nativeThreadId), (ask) => {
      const held = this.lookup(ask.environmentId, ask.nativeThreadId);
      return held ? this.wordsOf(held, ask, this.unheard(ask.environmentId, held)).read : null;
    });
    this.drafts = new LinkedDrafts(config, store, (id) => this.cards.keeps(id));
  }

  /** Until when an ask is an old one, which `oldAsksUntil` reads: it never alerts when it is first seen or opens again. */
  set oldUntil(until: LinkedCards['oldUntil']) { this.cards.oldUntil = until; }

  /** When the kit was last seen on this computer, in milliseconds. */
  private sawKit(): number {
    const now = Date.now();
    if (this.kit.isAvailable()) {
      this.kitSeen = now;
      if (now - this.kitNoted >= KIT_NOTED_MS) this.store.setMeta(KIT_SEEN, new Date(this.kitNoted = now).toISOString());
    }
    return this.kitSeen ??= time(this.store.getMeta(KIT_SEEN));
  }

  /**
   * Since when a question in plain words is an ask on a machine, in milliseconds: some days before the machine
   * was first connected, or before the first start that knew such questions. Never where the kit is installed, whose
   * agents write closing lines when they wait, nor for what they asked before it was gone.
   */
  private plainSince({ adapter: { host } }: Host): number {
    const kit = this.sawKit();
    if (Date.now() - kit < KIT_GONE_MS) return Infinity;
    return Math.max(kit, Math.max(this.cards.oldUntil.plain, time(host.firstAddedAt ?? host.addedAt)) - PLAIN_MS);
  }

  attach(adapter: T3HostAdapter) {
    const prior = this.hosts.get(adapter.host.id);
    // One that is paired again counts as heard, so its work has to stay until the new connection sends its list.
    if (prior && prior.adapter !== adapter && adapter.work && prior.adapter.work) adapter.work.goOnFrom(prior.adapter.work);
    adapter.onWork = () => this.onWork?.();
    if (adapter.work) adapter.work.onPulls = (sights) => this.pulls?.hear(adapter.host.id, sights);
    this.hosts.set(adapter.host.id, { adapter,
      ending: (id) => (message, digest) => this.store.asksRead.discovery(this.keyOf(adapter.host.id, id), message, digest),
      threads: prior?.threads ?? new Map(), providers: prior?.providers ?? [],
      projects: prior?.projects ?? new Map(), plans: prior?.plans ?? [], settings: prior?.settings ?? null,
      plansAt: prior?.plansAt ?? 0, heardAt: prior?.heardAt ?? -Infinity, listed: prior?.listed ?? false, back: prior?.back });
    if (adapter.host.enabled) this.drafts.comeBack(adapter.host.id);
    if (!prior) this.waitForList(adapter.host.id);
  }

  /** After a start, what a machine brought before it waits for the rest too, which its list has yet to name. */
  private waitForList(id: string) {
    const cards = new Set(this.untold?.(id).map((card) => card.id));
    if (!cards.size) return;
    // No thread has this name, so it stays until the list is here.
    this.hosts.get(id)!.back = { left: new Set(['']), until: -Infinity, cards };
    this.tellTogether(id);
  }

  /** A machine taken out of Connections takes its cards off the list, and its drafts out of Comms. Closed says why. */
  remove(id: string) {
    this.cards.remove(id);
    this.pulls?.forget(id);
    this.drafts.leave(id);
    clearTimeout(this.hosts.get(id)?.back?.ends);
    this.hosts.delete(id);
  }

  /** Takes what T3 said. Returns whether it may open or close a card, and does not only tell how an agent gets on. */
  update(id: string, event: StreamEvent): ForCards {
    const host = this.hosts.get(id);
    if (!host) return null;
    host.heardAt = Date.now();
    host.listed ||= event.type === 'snapshot';
    const threadId = threadOf(event);
    const known = host.threads.get(threadId ?? '');
    const [before, gotSoFar] = [restsOn(known), gotTo(known)];
    if (event.type === 'thread.removed') this.rememberRemoved(id, host.threads.get(event.threadId));
    const listed = event.type === 'snapshot' ? new Set([...event.threads.map((t) => t.id), ...(event.unread ?? [])]) : null;
    if (listed) for (const [threadId, state] of host.threads) if (!listed.has(threadId)) this.rememberRemoved(id, state);
    const { ids, fresh, window } = reduce(host, event);
    const state = host.threads.get(threadId ?? '');
    // A step right after an agent's message is the one by which the history reader takes it for sent.
    const wentOn = event.type === 'conversation.updated' ? state?.evidence.marks.at(-1)?.agent : gotTo(state) !== gotSoFar;
    const forCards = mayChangeCards(event, before, state) ?? (threadId && wentOn && this.store.hasOtherOpenAsk(threadId, '') ? 'certain' : null);
    if (event.type === 'conversation.updated') return forCards;
    if (event.type === 'snapshot' && this.onReturned) {
      // T3 sends each thread by itself after its list, but for those whose last message the list has.
      const left = event.threads.filter((row) => !row.latestVisibleMessage).map((row) => row.id);
      const until = event.threads.reduce((newest, row) => Math.max(newest, time(row.updatedAt), time(row.latestRunCompletedAt)), -Infinity);
      host.back = { left: new Set(left), until, cards: host.back?.cards ?? new Set(), ends: host.back?.ends };
    } else if (event.type === 'projection' || event.type === 'thread.removed') host.back?.left.delete(event.threadId);
    this.settle(host, ids, listed, fresh, window ?? null);
    // An agent's thread can have left by the time T3 says how its question or its sign-in ended.
    const end = event.type === 'runtime-request.updated' ? event.request : event.type === 'sign-in.updated' ? asRequest(event.item)
      : event.type === 'sign-in.gone' ? asGone(event.id) : null;
    if (threadId && !state && end && end.status !== 'pending') this.closeRequests(id, threadId, { ends: new Map([[end.id, { end, isLive: true }]]), approvals: new Map() });
    this.file();
    for (const threadId of ids) {
      const state = host.threads.get(threadId);
      if (state) this.drafts.look(id, state);
    }
    return forCards;
  }

  /** Tells of what a machine brought once every thread of it is read, or at the latest when that `isDue`. */
  private tellTogether(id: string, isDue = false) {
    const host = this.hosts.get(id);
    const back = host?.back;
    if (!back) return;
    // An ask of it can still wait for its card: for the words of T3's form, or on this computer for the history reader.
    const isRead = !back.left.size && !this.asks.due().some((ask) => ask.environmentId === id && ask.status === 'open');
    if (!isRead && !isDue) {
      if (back.cards.size) back.ends ??= setTimeout(() => this.tellTogether(id, true), TOGETHER_MS).unref();
      return;
    }
    clearTimeout(back.ends);
    host.back = isRead ? undefined : { ...back, cards: new Set(), ends: undefined };
    const cards = [...back.cards].flatMap((card) => this.store.getCardById(card) ?? []).filter((card) => card.status === 'open' && this.shows(card));
    if (cards.length) this.onReturned?.(cards);
  }

  /** Whether an alert is about to tell of this card together with others. */
  holds(card: InboxCard): boolean {
    return [...this.hosts.values()].some(({ back }) => back?.cards.has(card.id));
  }

  /** Whether the machine of this card has yet to say how the card stands, since this start or since it is back. */
  awaits(card: InboxCard): boolean {
    const host = this.hosts.get(linkedSource(card)?.environmentId ?? '');
    return Boolean(host && (host.heardAt === -Infinity || host.back));
  }

  /** Brings the cards up to date with the asks, and alerts for the new ones. Returns whether a card changed. */
  private file(): boolean {
    this.drafts.nameThreads();
    const { opened, changed, next } = this.cards.file();
    clearTimeout(this.later);
    this.later = next === null ? undefined : setTimeout(() => { if (this.file()) this.onChanged?.(); }, next).unref();
    for (const card of opened) {
      if (!this.shows(card)) continue;
      const back = this.hosts.get(linkedSource(card)?.environmentId ?? '')?.back;
      if (back && time(card.askCreatedAt) <= back.until) {
        back.cards.add(card.id);
        this.onHeld?.(card);
      } else this.onOpened?.(card);
    }
    for (const id of this.hosts.keys()) this.tellTogether(id);
    return changed;
  }

  /**
   * The history reader was just checked, so an ask that waited for a reader that does not read shows
   * now. Cards that a person opened again, changed contexts and machines turned off are looked at as well.
   */
  check() {
    const cards = this.cards.check();
    const leftToKit = Date.now() - this.sawKit() < KIT_GONE_MS;
    // The kit is gone, so what its agents asked since counts, also in a thread that T3 says nothing new of.
    if (this.leftToKit && !leftToKit) for (const host of this.hosts.values()) this.settle(host, [...host.threads.keys()], null);
    this.leftToKit = leftToKit;
    // Somebody put the card away that another ask of its thread waits behind, so that one has its turn.
    for (const host of this.hosts.values()) {
      const free = [...host.threads].filter(([, { waitsBehind }]) => waitsBehind && !this.cards.isInFront(waitsBehind)).map(([id]) => id);
      // T3 does not send what a person wrote, so that they did has to do.
      const mute = [...host.threads].filter(([, state]) => isLate(state)).map(([id, state]) => { state.unseen = null; return id; });
      this.settle(host, [...free, ...mute], null);
    }
    const filed = this.file();
    const drafts = this.drafts.check([...this.hosts].map(([id, { adapter, threads }]) =>
      [id, { enabled: adapter.host.enabled, threads: threads.values() }]));
    if (cards || filed || drafts) this.onChanged?.();
  }

  /**
   * Whether a card is on the list now. One of a machine that is turned off, or of a thread snoozed in
   * T3, is not. The history reader knows of neither, so the link to this computer's T3 says it of the
   * cards that reader filed.
   */
  shows(card: InboxCard): boolean {
    const linked = linkedSource(card);
    const source = linked ?? this.overTheLink(card);
    if (!source) return true;
    const host = this.hosts.get(source.environmentId);
    // What came over the link is never newer than what T3 last sent over it.
    return Boolean(host?.adapter.host.enabled) && !this.snoozed(host!, source, linked ? -Infinity : time(card.askCreatedAt));
  }

  /**
   * Whether the thread of an ask is snoozed in T3, as T3 last said over the link. While T3's list is not
   * here, every open ask of the thread stores it, so any of them says it for one that the link never
   * stored: an earlier ask of several, or a report on a run that the link stored by the run alone.
   *
   * While the link is away, the snooze holds back no ask from after that. The person may have ended the
   * snooze since, which nothing here can tell, and an ask too many is better than one that nobody sees.
   */
  private snoozed(host: Host, source: Parameters<typeof shownAsk>[0], asked: number): boolean {
    const state = host.threads.get(source.threadId);
    if (state) return lasts(state.row.snoozedUntil) && (host.adapter.status === 'online' || asked <= host.heardAt);
    const stored = this.asks.open(source.environmentId, source.threadId).find((ask) => time(ask.askAt) >= asked);
    return lasts(stored ? stored.snoozedUntil : this.asks.snoozedUntil(shownAsk(source)));
  }

  /** What the link to this computer's T3 calls the ask of a card that the history reader filed. Null without that link. */
  private overTheLink(card: InboxCard) {
    const environmentId = this.config.t3EnvironmentId;
    if (!card.threadId || card.source === 'health' || !this.hosts.has(environmentId)) return null;
    return { environmentId, threadId: card.threadId, askId: askOf(card) ?? '' };
  }

  /** The open cards the links keep, those off the list too. */
  private open(): InboxCard[] {
    return this.store.listCards('open').filter(linkedSource);
  }

  /** Those of them that are on the list now. */
  private onList(): InboxCard[] {
    return this.open().filter((card) => this.shows(card));
  }

  private rememberRemoved(environmentId: string, state?: Thread) {
    if (!state) return;
    const key = scoped(environmentId, state.row.id);
    this.removed.delete(key);
    this.removed.set(key, this.place(environmentId, state).groupId);
    while (this.removed.size > REMOVED_LIMIT) this.removed.delete(this.removed.keys().next().value!);
  }

  /** A project a thread can start in on a machine, or null when that T3 no longer lists it or this inbox leaves it out. */
  project(id: string, projectId: string): Project | null {
    const project = this.hosts.get(id)?.projects.get(projectId);
    return project && !project.archivedAt && !project.deletedAt && !isExcludedThreadTitle(this.config, project.title) ? project : null;
  }

  /** A machine's plans as T3 last named them, also while it is away. */
  lastPlans(id: string): readonly T3ProviderLimits[] { return this.hosts.get(id)?.plans ?? []; }

  /** The projects of every machine where threads start over the connection, by their title, with the plan T3 would pick now. */
  projects(): T3Project[] {
    const [now, groupOf] = [Date.now(), this.groups()];
    return [...this.hosts].filter(([, { adapter }]) => adapter.startsThreads).flatMap(([id, { adapter, projects, plans, settings, threads }]) => {
      const machine = settings && setupOf(settings, plans, [...threads.values()].map(({ row }) => row));
      return [...projects.keys()].flatMap((projectId) => this.project(id, projectId) ?? [])
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((project) => {
          const workspace = classifyWorkspace(this.config, project.title);
          const groupId = groupOf(workspace, { machine: id, project: project.id, repository: adapter.work.repositoryNow(project.id) });
          return { ...listedProject(machine, project, workspace, id, now), groupId };
        });
    });
  }

  /** The threads this inbox holds of a machine, by T3's ID. */
  threads(id: string): ReadonlyMap<string, Thread> { return this.hosts.get(id)?.threads ?? new Map(); }

  lookup(id: string, threadId: string) { return this.threads(id).get(threadId); }

  /** How a thread stands that this app started. Null when its machine is no longer in Connections. */
  startedThread(id: string, threadId: string): StartedThread | null {
    const host = this.hosts.get(id);
    if (!host) return null;
    const state = host.threads.get(threadId);
    const status = state && statusOf(state, false);
    return {
      machine: tags(host.adapter), title: state?.row.title ?? null,
      there: state ? true : host.listed && host.adapter.status === 'online' ? false : null,
      run: status === 'running' ? 'works' : !state?.row.latestRunId ? 'none' : status === 'failed' ? 'failed' : 'over',
      runId: state?.row.latestRunId || null,
    };
  }

  /**
   * Records the asks each changed thread waits on, and closes stored ones that T3 shows were dealt
   * with. `listed` names every thread of a full thread list: a stored ask whose thread is missing from
   * it left T3. Such an ask is weighed again like an open one once its thread is back. `fresh` marks a
   * full read from T3 that is newer than everything known about the thread; only such a read may open
   * again an ask that an older inference closed, or one that it shows nothing about. `read` is a
   * full read's messages in T3's own order, every one it sent, fresh or not. An ask whose card a person
   * opened again is weighed by `closureOf` alone, which knows since when.
   */
  private settle(host: Host, ids: readonly string[], listed: ReadonlySet<string> | null, fresh = false,
    read: readonly MessageMark[] | null = null) {
    const environmentId = host.adapter.host.id;
    const plainSince = this.plainSince(host);
    const threads = [...new Set(ids)];
    for (const threadId of threads) {
      const held = host.threads.get(threadId);
      if (!held) {
        for (const ask of this.asks.open(environmentId, threadId)) this.leave(ask);
        continue;
      }
      // What a person sent from this inbox without answering, such as a question back, closes nothing, nor does a message
      // that the agent never got.
      this.noteShown(environmentId, threadId, read !== null);
      this.tellReach(environmentId, held);
      const gone = this.unheard(environmentId, held);
      // A form answer or approval feedback can be the person's first word. Count it before removing T3's copies.
      const opened = isOpenedByPerson(held.row.byFlow ? { ...held.row, byFlow: false } : held.row);
      const firstWord = opened ? -Infinity : held.evidence.marks.find((m) => m.human)?.at ?? held.evidence.humanAt;
      held.evidence.otherwiseFrom = held.row.byFlow && !opened ? (Number.isFinite(firstWord) ? firstWord : Infinity) : undefined;
      held.evidence.plainSince = plainSince;
      held.evidence.agentSince = Math.max(held.row.byFlow ? -Infinity : firstWord, this.cards.oldUntil.agentTurns - PLAIN_MS);
      // What they said to a request of T3's own counts from when T3 says how that ended, so this comes first.
      this.closeRequests(environmentId, threadId, held);
      const state = { ...held, evidence: this.evidenceOf(environmentId, threadId)! };
      state.evidence.plainKinds = this.asks.plainKinds(environmentId, threadId);
      const copies = copiesIn(read ?? [], state.evidence.doneRuleFrom);
      const window = read && notAnswers(read.filter(({ id }) => !copies.has(id)), state.evidence.asides ?? []);
      const runs = runList(state);
      const stillFailed = state.row.status === 'failed';
      this.takeBack(environmentId, held, state.evidence, runs, state.evidence.asides ?? [], gone);
      const stored = this.asks.standing(environmentId, threadId);
      const ordinary = stored.filter(ordinaryPlain);
      state.evidence.waitingPlain = ordinary.length > 0;
      const weighed = new Map<string, Weighed>();
      /** What the person's words are for an ask that waits, looked at before a rule closes it. */
      const onWords = (ask: AskInput): Weighed => {
        if (this.asks.get(ask.id)?.status === 'done' && !stored.some(({ id }) => id === ask.id)) return NO_WORDS;
        const known = weighed.get(ask.id) ?? this.wordsOf(held, ask, gone);
        weighed.set(ask.id, known);
        return known;
      };
      // First those that were here before: what the person wrote is for them, and an ask that says the same again goes by that.
      for (const ask of stored) onWords(ask);
      /** Whether the person moved something of an ask to another day. It stays then, whatever the agent does until it asks anew. */
      const isKept = (ask: AskInput) => this.isPutOff(state, ask, onWords(ask).read);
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
        const now = closureOf({ ...ask, kind: ask.kind }, state.evidence, stillFailed, runs, true);
        if (later) this.asks.confirmAnswered(ask.id, { ...ask.closure, by: later.id });
        else if (now?.answered && !now.tie) {
          const report = now.report ? { report: now.report, reportAt: now.reportAt ?? null }
            : { report: ask.closure?.report ?? null, reportAt: ask.closure?.reportAt ?? null };
          if (!(time(report.reportAt) < time(ask.closure?.reportAt))) this.asks.confirmAnswered(ask.id, { ...now, ...report });
        }
      }

      // Only a repeat of an open card can be quiet, and only if every item was already on that card.
      const repeats = new Map<MessageMark, boolean>();
      const weigh = (ask: StoredAsk) => {
        if (ask.kind === 'request') return null;
        // T3 can try a run again that ended well with a report. Once it calls that run failed, the report goes with it.
        const kind = tellsOfFailure(ask) && state.runStates.get(ask.content.runId ?? '') === 'failed' ? 'failed' : ask.kind;
        const by = (evidence: ThreadEvidence) => closureOf({ ...ask, kind }, evidence, stillFailed, runs);
        // Whatever a person writes sends a failed run on.
        const words = kind === 'failed' ? NO_WORDS : onWords(ask);
        if (words.waits) return null;
        const moved = kind !== 'failed' && this.postponement(state, ask, words.read);
        if (moved) {
          const { later, card } = moved;
          if (!later) return null;
          if (kind === 'closing' && card?.status === 'open' && later.closing && state.evidence.marks.some((m) =>
            words.read?.words.has(m.id) && time(wordedAt(m)) <= time(later.writtenAt) && wasUnread(state, m, time(later.writtenAt)))) {
            repeats.set(later, repeatsOpenItems(this.cards.asShown(askIn(later, ask)), {}, card));
          }
        }
        const evidence = withAsides(state.evidence, words.asides);
        const closed = by(evidence);
        // While a plan reads what they wrote, only a newer ask takes its place: they may have moved it to another day.
        if (awaitingWords(words) && closed && !closed.answered && kind !== 'plain' && closed.note !== ASKED_AGAIN) return null;
        // What a person wrote since can be their reply to something else.
        return closed?.answered ? by(withAsides(evidence, this.notFor({ ...ask, kind }))) : closed;
      };
      const closures = new Map(stored.map((ask) => [ask, weigh(ask)]));
      // A person's message can have answered the ordinary question while its machine was away.
      state.evidence.waitingPlain = ordinary.some((ask) => !closures.get(ask));

      // The newest report filed for the thread marks the latest failure seen. Of two reports, the one
      // filed later is the newer one when both were written the same moment.
      const newest = this.asks.newestReport(environmentId, threadId);
      const latest = latestRun(state);
      // A question the agent went on after before a person connected this machine is an old one, read by the old rule.
      const atFirst = { ...state.evidence, doneRuleFrom: Math.max(state.evidence.doneRuleFrom!, time(host.adapter.host.addedAt)) };
      // So is one with a message after it that was a question here before it could not be read any more: that one took its
      // place. A draft that the agent did not stop for waits for an answer of its own.
      const unreadAfter = (ask: AskInput) => {
        const { marks } = state.evidence;
        const waitsAlone = ask.kind === 'wish' && holdsDraft(ask.content.body);
        return waitsAlone ? [] : marks.slice(marks.findIndex((m) => m.id === ask.askId) + 1).filter((m) => m.unread);
      };
      const replaced = (ask: AskInput) => unreadAfter(ask).some((m) => this.asks.get(`${scoped(environmentId, threadId)}/${m.id}`));
      const passed = (ask: AskInput) => {
        if (!(ask.kind === 'closing' || isInPassing(ask)) || this.asks.get(ask.id) || isKept(ask)) return false;
        const its = withAsides(atFirst, onWords(ask).asides);
        return !(isInPassing(ask) ? openInPassing(its) : openClosingAsks(its)).some((mark) => mark.id === ask.askId) || replaced(ask);
      };
      const isInFront = (id: string, newer?: AskInput) => this.cards.isInFront(id, newer);
      const storedById = new Map(stored.map((ask) => [ask.id, ask]));
      const extraAsides = (ask: AskInput): readonly Aside[] => {
        const own = storedById.get(ask.id);
        return own ? this.notFor(own) : [];
      };
      const found = liveAsks(host.adapter, host.providers, state, repeats, isInFront, onWords, isKept, extraAsides).filter((ask) => !passed(ask)).flatMap((ask): AskInput[] => {
        // T3 called this report's run failed and no longer does, so the failure it told of is over.
        if (ask.kind === 'closing' && tellsOfFailure(ask) && this.asks.get(ask.id)?.kind === 'failed') return [];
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
          if (!window) {
            for (const { evidence } of new Set([held, state])) evidence.marks = evidence.marks.filter((m) => m.id !== ask.askId);
          }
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
        // So does a question the failed run ended with, which says both, and a report from when T3 said that
        // the run had ended well. Both close by their own rules below.
        const own = stored.findLast((s) => {
          if (isPlaceholder(s) || (!tellsOfFailure(s) && !s.content.runFailed)) return false;
          // A closing ask that is closing on this very pass no longer shows this run's failure.
          if (s.kind === 'closing' && closures.get(s)) return false;
          const reported = failedRunOf(s);
          if (latest.id && !latest.startedAt) return reported.id === latest.id;
          return (!latest.id || !reported.id || reported.id === latest.id) && time(s.askAt) >= time(latest.startedAt);
        });
        if (own?.kind === 'closing') {
          // The question says why its run failed too, also while the thread itself was not read again.
          if (own.status === 'open' && own.content.runFailed && ask.content.failure) {
            own.content = { ...own.content, failure: ask.content.failure };
            this.asks.record(own);
          }
          return [];
        }
        // T3 can try a failed run again, so its end is the one that this row names, and so is why it failed.
        const { runEndedAt } = ask.content;
        const its = own ?? ask;
        // An older T3 says why only in the thread itself, as the run ends. After a restart the stored card still knows.
        const before = stored.find((s) => s.id === its.id)?.content;
        const failure = ask.content.failure ?? (runEndedAt && before?.runEndedAt === runEndedAt ? before.failure : undefined);
        return [{ ...its, content: { ...its.content, runEndedAt, failure } }];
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
        const reopenedAt = stored.find((s) => s.id === ask.id)?.reopenedAt;
        const closed = closureOf({ ...ask, kind: 'failed', reopenedAt }, state.evidence, true, runs);
        const before = closed || reopenedAt ? null : settled.find((s) => s.id !== ask.id && sameFailure(s, ask, runs));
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
      const open = stored.filter((ask) => !ask.reopenedAt && !closures.get(ask) && !found.some(({ id }) => id === ask.id));
      // Each search keeps its own newest question, including one that T3 no longer sends.
      const plain = [...found, ...open].filter(replacesPlain).sort(firstPlain);
      const question = plain.find((ask) => !ask.content.agentTurn);
      const extra = plain.find((ask) => ask.content.agentTurn);
      const isReplaced = (ask: StoredAsk) => !isKept(ask) && this.asks.isReplaced(ask);
      // Closing lines that closed with their thread open again below, with a full read that shows the thread is back.
      const others = [...found.filter((ask) => ask.kind !== 'plain' && !answers.has(ask)),
        ...open.filter((ask) => ask.kind === 'closing' && (ask.status === 'open' || (fresh && !isReplaced(ask))))];
      const record = (ask: AskInput) => {
        // After a start T3 names a question before it sends the words, which are known from before. Words that it did
        // send and that no card can show take the place of those. A later one under the same ID has words of its own.
        const entry = state.questions.get(ask.askId);
        const hasWords = entry !== undefined && entry.at === time(ask.askAt);
        const isUnsaid = (ask.content.question === null && !hasWords) || ask.content.approval?.version === null;
        const before = isUnsaid ? stored.find(({ id, askAt }) => id === ask.id && !(time(ask.askAt) > time(askAt)))?.content : undefined;
        if (before?.question) ask.content = { ...ask.content, summary: before.summary, body: before.body, question: before.question };
        if (before?.approval) ask.content = { ...ask.content, summary: before.summary, body: before.body, approval: before.approval };
        // Of a sign-in only its line is known from before.
        const line = ask.content.signIn === null ? stored.find(({ id }) => id === ask.id)?.content : undefined;
        if (line?.signIn) ask.content = { ...line, title: ask.content.title, threadTitle: ask.content.threadTitle };
        // A full read may open again an ask that an inference closed: a message that asks, or the
        // agent's own report on a failed run that is still the thread's latest word. A run's
        // placeholder, once its report replaced it, never opens again. An ask a person answered opens
        // again only when all the answer was is a message of the ask's own moment that reached this
        // inbox after the ask, and the read lists that very message before it. A question or an approval
        // opens again however it ended, once T3 says that it waits for an answer to it anew.
        // One with a message after it that cannot be read stays closed: that message may have replaced it.
        const reopenedPlaceholder = isPlaceholder(ask) &&
          stored.some((s) => s.kind === 'closing' && s.content.runFailed && closures.get(s) && !closures.get(s)!.answered &&
            onOneRun(s, ask, runs) && isInFront(s.id)) &&
          (!newest || !onOneRun(newest, ask, runs));
        const reopen = ask.kind === 'request' ? state.again.delete(ask.askId)
          : reopenedPlaceholder || (fresh && !isPlaceholder(ask) && !unreadAfter(ask).length);
        const prior = ask.kind === 'request' && ask.content.signIn === undefined ? this.asks.get(ask.id) : null;
        if (ask.kind === 'plain' && time(ask.askAt) <= this.cards.oldUntil.discovery &&
          state.evidence.marks.some((m) => m.id === ask.askId && m.discovered)) ask.content.quietDiscovery = true;
        this.asks.record(ask, reopen, first(ask.askId));
        if (prior?.cardId && time(ask.askAt) > time(prior.askAt) && !this.store.getCardById(prior.cardId)) {
          this.store.releasePush([askAlias(ask.environmentId, ask.nativeThreadId, ask.askId)], prior.cardId);
        }
      };
      for (const ask of others) if (found.includes(ask)) record(ask);
      const known = stored.find((ask) => ask.id === question?.id);
      // Whether the question waits behind the card of an ask. One that was answered here still counts for a question
      // that waited then, because the answer is for both. T3 says so as soon as it shows that answer.
      const holdsBack = ({ id }: AskInput) => {
        const ask = this.asks.get(id)!;
        if (stands(ask)) return isInFront(id);
        return ask.resolutionNote === 'answered_in_dusk' && known?.resolutionNote === BEHIND && time(ask.resolvedAt) >= time(known.resolvedAt);
      };
      const asked = question && (state.evidence.marks.find((m) => m.id === question.askId)
        ?? { runId: question.content.runId ?? null, at: time(question.askAt) });
      // One card for one stop, for as long as that card is on the list. A run that failed later is a stop of its own, so
      // the question stays next to it. What that run asked itself is on its card. An offer waits while the thread's last
      // word is that something failed. For what the agent asked in passing it did not stop, so no question waits for that.
      const onlyFailed = (ask: AskInput) => ask.kind === 'failed' || (tellsOfFailure(ask) && !ask.content.items.length);
      const isLaterFailure = (ask: AskInput) => onlyFailed(ask) && !onRun(asked!, ask.kind === 'failed' ? latest : resolveRun(failedRunOf(ask), runs));
      // A message to another card of the thread hides here that T3 has yet to show the answer to what was in front.
      const front = held.waitsBehind && !others.some(({ id }) => id === held.waitsBehind) ? this.asks.get(held.waitsBehind) : null;
      const answeredHere = front?.kind === 'closing' && front.resolutionNote === 'answered_in_dusk' ? [front] : [];
      // One that the person moved to another day is out of the way of what the agent asks today.
      const inFront = question ? [...others, ...answeredHere].filter((ask) => !isInPassing(ask) && !isLaterFailure(ask) && !isKept(ask) && holdsBack(ask)) : [];
      const isUp = !inFront.length && !(question?.content.offer && others.some(onlyFailed));
      // What T3 asks itself is in front of closing lines too.
      held.waitsBehind = (inFront[0] ?? found.find((ask) => ask.kind === 'request' && isInFront(ask.id)))?.id ?? null;
      // A run whose last messages are not here yet may have dealt with a question that has no card.
      const isSure = !held.behind.size;
      // Remember a repeat by its message ID. Once the person closes the original, a full read must not bring the repeat back.
      const waits = (ask: AskInput) => {
        const prior = storedById.get(ask.id);
        return prior ? !closures.get(prior) && isInFront(prior.id) : !this.asks.get(ask.id);
      };
      if (isSure && extra && !this.asks.get(extra.id)) {
        // Close can leave the stored question open after the person moved or reopened its card.
        const waiting: AskInput[] = stored.filter((ask) => {
          if (ask.status !== 'open' || !replacesPlain(ask) || closures.get(ask) || !(ask.reopenedAt || ask.content.reminded || isKept(ask))) return false;
          if (!ask.cardId) return true;
          const card = this.store.getCardById(ask.cardId);
          return card?.status === 'open' || card?.status === 'snoozed';
        });
        // After time offline a later turn can already be here. Compare a still-open report with what waited when it came.
        const { marks } = state.evidence;
        const at = marks.findIndex((mark) => mark.id === extra.askId);
        if (question && at >= 0 && marks.findIndex((mark) => mark.id === question.askId) > at) {
          const then = { ...state, evidence: { ...state.evidence, marks: marks.slice(0, at) } };
          const prior = liveAsks(host.adapter, host.providers, then, new Map(), isInFront, onWords, isKept, extraAsides).find(ordinaryPlain);
          if (prior && (storedById.has(prior.id) ? isInFront(prior.id) : !this.asks.get(prior.id))) waiting.unshift(prior);
        } else if (question && waits(question)) waiting.unshift(question);
        // The person's earlier words may already answer the original. A later reminder then needs its own card.
        const original = waiting.find((ask) => !hasUnreadWords(onWords(ask)) && repeatsPlain(extra.content, ask.content));
        if (original) {
          record(extra);
          this.asks.resolve(extra.id, 'repeated_question');
          if (!this.asks.get(original.id)) record(original);
          this.asks.remind(original.id);
          // Each pass rules out one new message. Find the previous report before closing any waiting card.
          threads.push(threadId);
          continue;
        }
      }
      const live = found.filter((ask) => ask.kind === 'plain' ? isSure &&
        (ask.content.agentTurn ? ask.id === extra?.id : ask.content.handed || (isUp && ask.id === question?.id)) : others.includes(ask));
      for (const ask of live) if (ask.content.handed || ask.content.agentTurn) record(ask);
      if (question && isSure && (isUp ? live.includes(question) : !known)) {
        record(question);
        // One that waits is kept as well: by the time it has its turn, T3 may not send it any more.
        if (!isUp) this.asks.resolve(question.id, BEHIND);
      }
      const current = new Set(live.map((ask) => ask.id));
      const failing = live.filter((ask) => tellsOfFailure(ask) || ask.content.runFailed);
      // A report on a run that ended well can be older than the failure: that run is being tried again.
      const newer = (ask: StoredAsk) => failing.some((f) => f.kind === 'failed' || f.content.runFailed || time(f.askAt) >= time(ask.askAt));
      const answer = [...answers.values()][0] ?? null;
      for (const ask of stored) {
        if (current.has(ask.id)) continue;
        if (ask.kind === 'request') {
          const isGone = (ask.content.signIn !== undefined ? state.finished.has(ask.askId) : isOver(state, { id: ask.askId, createdAt: ask.askAt }))
            || (state.requestsKnown && !state.requests.has(ask.askId));
          if (isGone && !canWaitUnnamed(held, ask)) this.noLongerWaits(ask, held);
          continue;
        }
        // Another ask on the thread that tells of a failure is newer news: a later one, or the agent's
        // own report on this one, which this device's reader files under the report's message.
        if (!ask.reopenedAt && tellsOfFailure(ask) && newer(ask)) this.asks.resolve(ask.id, 'superseded_in_t3');
        // A person answered the thread's latest failure, so the run's placeholder, or an older
        // report, waits on nobody either, whatever time the thread list gave it.
        else if (!ask.reopenedAt && ask.kind === 'failed' && answer) this.asks.resolve(ask.id, 'answered_in_t3', answer);
        else {
          const closed = closures.get(ask);
          const isMovable = replacesPlain(ask) && !ask.reopenedAt && !isKept(ask);
          if (closed) {
            this.asks.resolve(ask.id, closed.note, closed);
            // The same question again stands for both, so it stays as the one before would have.
            if (!closed.answered && ask.content.reminded && question && question.id !== ask.id && asksSame(question.content, ask.content)) this.asks.remind(question.id);
          } else if (isMovable && !ask.content.reminded && ask.id !== (ask.content.agentTurn ? extra : question)?.id) this.asks.resolve(ask.id, 'superseded_in_t3');
          // The thread waits for something else first. The question stands, and comes back after that. So does one whose
          // thread is back in the list, once a full read says that nothing dealt with it.
          else if (isMovable && !ask.content.agentTurn && !isUp) {
            if (ask.status === 'open' || (fresh && ask.resolutionNote === LEFT_LIST)) this.asks.resolve(ask.id, BEHIND);
          } else if (ask.kind === 'plain' && ask.status === 'done') {
            // Only a full read says what became of a question while its thread was not in the list.
            if (fresh || (ask.resolutionNote === BEHIND && isSure)) this.asks.restore(ask.id);
          }
          // A closing block that closed with its thread, and a full read shows nothing that dealt with
          // it. It stands, as it would had the thread stayed, unless a later one stored here replaced it.
          else if (fresh && ask.kind !== 'failed' && ask.status === 'done') {
            if (isReplaced(ask)) this.asks.resolve(ask.id, ASKED_AGAIN);
            else this.asks.restore(ask.id);
          } else if (ask.status === 'open') {
            // The agent went on so far, also without a word, that the read does not hold the ask any more.
            const outOfSight = fresh && ask.kind !== 'failed' && window && !window.some((m) => m.id === ask.askId);
            this.noteWentOn(ask, state.evidence.marks, outOfSight ? 1 : 0);
          }
        }
      }
      for (const { id } of [...live, ...stored]) {
        const ask = this.asks.get(id);
        const read = ask?.status === 'open' ? onWords(ask).read : null;
        // Such as of an ask that says once more what the person has answered already.
        if (read && this.cards.isBehind(ask!, read)) this.asks.fileAgain(id);
      }
      if (live.length || stored.length) {
        this.asks.rename(environmentId, threadId, state.row.title);
        this.asks.snooze(environmentId, threadId, state.row.snoozedUntil ?? null);
      }
      this.readSignIns(environmentId, held);
      if (held.rereadQuestions.size) {
        held.rereadQuestions.clear();
        this.onReread?.(environmentId, threadId);
      }
    }
    if (listed) {
      for (const ask of this.asks.open(environmentId)) {
        if (!listed.has(ask.nativeThreadId)) this.leave(ask);
      }
    }
  }

  /** The thread of an open ask is no longer here. An agent's leaves once T3 waits for nobody in it. */
  private leave(ask: StoredAsk) {
    if (ask.content.inAgents) return this.noLongerWaits(ask);
    this.asks.resolve(ask.id, LEFT_LIST);
    this.forgetTyped(ask);
  }

  /** Whether a question or an approval under this ID has moved on to a later asking since `askAt`. */
  isAdvanced(environmentId: string, threadId: string, requestId: string, askAt: string): boolean {
    const at = time(askAt);
    const held = this.lookup(environmentId, threadId);
    const pending = held?.requests.get(requestId);
    if (pending && !pending.userOnly && time(pending.createdAt) > at) return true;
    if ((held?.lastRequestAt.get(requestId) ?? -Infinity) > at) return true;
    if ((held?.finished.get(requestId) ?? -Infinity) > at) return true;
    const stored = this.asks.get(scoped(environmentId, threadId) + '/' + requestId);
    return stored !== null && stored.kind === 'request' && stored.content.signIn === undefined && time(stored.askAt) > at;
  }

  /** T3 no longer waits for this question, approval or sign-in, and did not say how it ended. `held` is its thread, while that is here. */
  private noLongerWaits(ask: StoredAsk, held?: Thread) {
    const { environmentId, nativeThreadId, askId, content } = ask;
    this.forgetTyped(ask);
    if (!this.asks.over(ask.id, NOT_PENDING)) return;
    if (content.signIn === undefined) this.onUnclear?.(environmentId, nativeThreadId, askId, (content.question ?? content.approval)?.itemId ?? null, ask.askAt);
    else if (held) {
      // `readSignIns` asks how it ended, and again with the next news when T3 cannot say so yet.
      held.readSignIns.delete(askId);
      held.unnamedSignIns.add(askId);
    } else void this.onUnread?.(environmentId, nativeThreadId, askId).catch(() => undefined);
  }

  /** T3 no longer waits for an answer to this ask. What a person typed for one goes. */
  private forgetTyped({ environmentId, nativeThreadId, kind, askId }: StoredAsk) {
    if (kind === 'request') this.store.answers.settle(this.keyOf(environmentId, nativeThreadId), askId);
  }

  /** The agent went on after an open ask that is not its last word. The answers to it quote it from then on. */
  private noteWentOn(ask: StoredAsk, marks: readonly MessageMark[], atLeast = 0) {
    const buriedTurns = Math.max(atLeast, marks.filter((m) => m.agent && !m.streaming && m.at > time(ask.askAt)).length);
    if (buriedTurns > (ask.content.buriedTurns ?? 0)) this.asks.record({ ...ask, content: { ...ask.content, buriedTurns } });
  }

  /**
   * A person opened the card of an ask again. Only what they do in T3 from now on closes it, by T3's clock: after
   * the newest moment T3 shows on its thread. While T3 does not list that thread, a closed ask stays closed,
   * because nothing there takes an answer.
   */
  private reopen(ask: StoredAsk) {
    const held = this.lookup(ask.environmentId, ask.nativeThreadId)?.evidence;
    if (!held && ask.status === 'done') return;
    const { marks, undone, humanAt, listedAt } = held ?? emptyEvidence();
    const at = Math.max(time(ask.askAt), newestOf(marks), undone.until, humanAt, listedAt);
    if (!Number.isFinite(at)) return;
    this.asks.reopen(ask.id, new Date(at).toISOString());
    this.noteWentOn(ask, marks);
  }

  /** Closes the questions and approvals of which T3 said how they ended, also one that closed before T3 said so. */
  private closeRequests(environmentId: string, threadId: string, { ends, approvals }: Pick<Thread, 'ends' | 'approvals'>) {
    if (!ends.size) return;
    for (const [askId, { end: { resolvedAt, answers, feedback } }] of ends) {
      if (resolvedAt && (feedback || Object.keys(answers ?? {}).length)) this.asks.said(shownAsk({ environmentId, threadId, askId }), resolvedAt);
    }
    for (const ask of this.asks.unclear(environmentId, threadId)) {
      const found = ends.get(ask.askId);
      if (!found) continue;
      const { end, isLive } = found;
      if (!isLive && !end.userOnly && ask.content.signIn === undefined && time(ask.askAt) > time(end.createdAt)) continue;
      const tried = this.store.answers.get(this.keyOf(environmentId, threadId), ask.askId);
      const { question, approval } = ask.content;
      const note = end.userOnly ? signInEnd(end.status ?? '')
        : approval ? howApprovalEnded(end, tried, approvals.get(ask.askId)?.version ?? approval.requestVersion ?? approval.version) : howItEnded(end, tried);
      this.asks.over(ask.id, note, told(question?.questions ?? [], end.answers ?? {}));
      if (ask.kind === 'request' && end.status && end.status !== 'resolved') {
        this.store.answers.noteWritten(this.keyOf(environmentId, threadId), ask.askId, '');
      }
      this.forgetTyped(ask);
    }
    ends.clear();
  }

  /**
   * Has T3 asked about the sign-ins of a thread that it has said nothing of but their IDs, and about those that it does not
   * name any more. One that failed is asked about at the next news: right after a new list T3 cannot be asked yet.
   */
  private readSignIns(environmentId: string, { row, requests, readSignIns, unnamedSignIns }: Thread) {
    const named = [...requests.values()].flatMap(({ id, userOnly }) => (userOnly ? [id] : []));
    for (const id of new Set([...named, ...unnamedSignIns])) {
      if (readSignIns.has(id)) continue;
      readSignIns.add(id);
      void this.onUnread?.(environmentId, row.id, id).then(() => unnamedSignIns.delete(id), () => readSignIns.delete(id));
    }
  }

  /** Whether an ask waits for the history reader: to file its card, or to close it. */
  get isWaitingForReader(): boolean {
    return this.later !== undefined;
  }

  /** Stops every wait, as the server closes. */
  stop() {
    clearTimeout(this.later);
    for (const { back } of this.hosts.values()) clearTimeout(back?.ends);
  }

  /** What T3 showed of a thread, with the messages told that answer nothing: our own, and those that the agent never got. Null while it lists no such thread. */
  private evidenceOf(environmentId: string, threadId: string): ThreadEvidence | null {
    const held = this.lookup(environmentId, threadId);
    if (!held) return null;
    const asides = [...this.asides(environmentId, threadId), ...this.unheard(environmentId, held)];
    // What they said to a request of T3's own is written down as a message of theirs, and answers nothing else.
    return withoutCopies({ ...withAsides(held.evidence, asides), doneRuleFrom: this.store.doneRuleFrom(),
      sent: this.store.repliesSentTo(this.keyOf(environmentId, threadId)), runStatus: (mark) => runStatus(held, mark) },
      this.asks.copiedAt(environmentId, threadId, held.requests));
  }

  /** Our own messages on a thread that left their ask open. */
  private asides(environmentId: string, threadId: string): (Aside & { askId: string })[] {
    return this.store.repliesLeavingAskOpen(this.keyOf(environmentId, threadId))
      .map(({ id, askId, writtenAt }) => ({ id, askId, at: writtenAt ? time(writtenAt) : null }));
  }

  /**
   * Our own messages on the thread of an ask that do not answer it: replies to another card, and answers to T3's own
   * forms sent from here (which T3 writes as `async-answer:<id>`). Whatever a person writes sends a failed run on, so
   * there each of them does. T3 can take one late: it can stand after an ask that came up meanwhile.
   */
  private notFor({ environmentId, nativeThreadId, cardId, kind, createdAt, reopenedAt }: StoredAsk): Aside[] {
    if (!cardId || (kind === 'failed' && !reopenedAt)) return [];
    const key = this.keyOf(environmentId, nativeThreadId);
    const since = new Date(time(createdAt) - TAKEN_LATE_MS).toISOString();
    const replies = this.store.repliesNotFor(cardId, key, since);
    const forms = kind === 'plain' ? [] : this.store.answers.forThread(key, since);
    return [...replies, ...forms].map(({ id, writtenAt }) => ({ id, at: writtenAt ? time(writtenAt) : null }));
  }

  // ---- What the person's own words settle, where a plan can read them ----

  /** Whether the history reader reads the threads of this machine: it is this computer, and nothing says that the reader fails. */
  private isReaders(environmentId: string): boolean {
    return environmentId === this.config.t3EnvironmentId && localHistoryState(this.config) !== 'unreadable';
  }

  /**
   * Whether the words that a person writes about this ask are read here. The history reader has its own look at the closing
   * lines that it files. Whatever a person writes sends a failed run on, and T3 has forms for what it asks itself.
   */
  private weighsWords(ask: AskInput): boolean {
    return ask.kind === 'plain' || ((ask.kind === 'closing' || isInPassing(ask)) && !this.isReaders(ask.environmentId));
  }

  /** The person's messages on a thread that never got to the agent. They answer nothing, also while no plan can read. */
  private unheard(environmentId: string, talk: Talk): Aside[] {
    const { answers } = this;
    const key = this.keyOf(environmentId, talk.evidence.threadId!);
    const isReaders = this.isReaders(environmentId);
    return answers ? talk.evidence.marks.filter((mark) => {
      if (mark.words === null || !(mark.at >= answers.from)) return false;
      const reach = reachOf(talk, mark);
      // T3 can leave out the run of a message that was taken out of the queue. Then it is as it was said before.
      return reach === 'never' || ((reach === null || isReaders) && answers.isGone(key, mark.id));
    }).map((mark) => ({ id: mark.id, at: time(wordedAt(mark)) })) : [];
  }

  /** Says which of the person's messages the agent got, where the history reader does not say it. */
  private tellReach(environmentId: string, talk: Talk) {
    const { answers } = this;
    if (!answers || this.isReaders(environmentId)) return;
    const key = this.keyOf(environmentId, talk.evidence.threadId!);
    const all = talk.evidence.marks.filter((mark) => mark.words !== null && mark.at >= answers.from)
      .map((mark) => ({ id: mark.id, reach: reachOf(talk, mark) }));
    for (const { id, reach } of all) if (reach === 'never') answers.gone(key, id);
    answers.reached(key, all.flatMap(({ id, reach }) => (reach === 'heard' || reach === 'waits' ? [id] : [])));
  }

  /**
   * The person's messages that count for an ask, the first they wrote first: those written after it, and those that the agent
   * had not read when it wrote the ask. An answer from the card of this ask counts when it was read, or when a version
   * before this one sent it. What a button says is on the card, or comes there with the next try. One from another card is left
   * out when this ask had a card too by then, and so is what they said to a request of T3's own.
   */
  private wordsFor(talk: Talk, ask: AskInput, stored: StoredAsk | null, kept: ReadonlySet<string>, gone: readonly Aside[]): MessageMark[] {
    const { environmentId, nativeThreadId, askId, askAt, content } = ask;
    const key = this.keyOf(environmentId, nativeThreadId);
    const writtenAt = time(content.writtenAt ?? askAt);
    const copies = copiesIn(talk.evidence.marks, this.store.doneRuleFrom());
    return talk.evidence.marks.filter((mark) => {
      const at = time(wordedAt(mark));
      if (!mark.words?.trim() || copies.has(mark.id) || at <= time(stored?.reopenedAt) || gone.some(({ id }) => id === mark.id) || reachOf(talk, mark) === 'never') return false;
      const isLater = at >= writtenAt;
      if (!isLater && !kept.has(mark.id) && !wasUnread(talk, mark, writtenAt)) return false;
      const sent = this.store.replyByMessage(key, mark.id);
      if (sent?.askMessageId === askId) {
        return kept.has(mark.id) || (time(sent.sentAt) < this.answers!.from && this.answers!.isMissed(this.asRead(ask), asWords(mark)));
      }
      const formAt = ask.kind !== 'plain' && mark.id.startsWith('async-answer:')
        ? this.store.answers.sentAt(key, mark.id.slice('async-answer:'.length)) : null;
      if (formAt !== null) return !isLater || !stored?.cardId || time(formAt) < time(stored.createdAt) - TAKEN_LATE_MS;
      return !sent || !isLater || !stored || time(sent.sentAt) < time(stored.createdAt);
    }).sort((a, b) => a.at - b.at);
  }

  /** Gives messages of the person the ask that they are for, when that is another one than this. */
  private withTheirAsk({ evidence: { marks } }: Talk, ask: AskInput): (words: MessageMark) => PersonsWords {
    const { environmentId, nativeThreadId, askId } = ask;
    // "Nothing new" is a question of its own only where it has a card.
    const shown = marks.filter(isAsking).map((mark) => ({ mark, one: askIn(mark, ask) }))
      .filter(({ mark, one }) => !saysNothingNew(mark.closing) || this.asks.get(one.id)).map(({ one }) => one);
    // T3 no longer sends the message of one that has waited for its day for long.
    const stored = this.asks.standing(environmentId, nativeThreadId)
      .filter((one) => one.kind !== 'request' && one.kind !== 'failed' && !shown.some(({ id }) => id === one.id));
    /** Whether the agent had stopped for one that nobody had answered by then. */
    const waitedAt = (one: AskInput, ms: number): boolean => {
      const its = this.asks.get(one.id);
      if (!its || isInPassing(its) || holdsDraft(its.content.body) || (tellsOfFailure(its) && !its.content.items.length)) return false;
      const { by, wroteAt } = its.closure ?? {};
      const closer = marks.find(({ id }) => id === by);
      return stands(its) || time(closer ? wordedAt(closer) : wroteAt) >= ms;
    };
    const asked = (one: AskInput): AskedAt => (
      { at: time(one.askAt), ask: this.asRead(one), isInPassing: isInPassing(one), waitedAt: (ms) => waitedAt(one, ms) });
    const [own, others] = [asked(ask), [...stored, ...shown].filter((one) => one.askId !== askId).map(asked)];
    // An answer from the card of another inbox has its ask in its own ID.
    const all = [askId, ...stored.map((one) => one.askId), ...marks.flatMap(({ agent, id }) => (agent ? [id] : []))];
    return (words) => theirAsk(asWords(words), own, others,
      this.store.replyByMessage(this.keyOf(environmentId, nativeThreadId), words.id)?.askMessageId ?? askOfReply(words.id, all));
  }

  /** An ask as its card shows it, for the reader of answers. */
  private asRead(ask: AskInput): OpenAsk {
    return { ...this.cards.asShown(ask), finishedAt: ask.askAt };
  }

  /** The message whose words closed the card of an ask, while the agent has said nothing since it had them. */
  private closedWith(talk: Talk, { askId, cardId }: StoredAsk): string | undefined {
    const card = cardId ? this.store.getCardById(cardId) : null;
    const said = card?.askMessageId === askId && isClosedByWords(card) ? closedByWords(card)!.said : undefined;
    const { marks } = talk.evidence;
    const mark = said && marks.find(({ id }) => id === said);
    if (!mark) return undefined;
    return marks.some((m) => m.agent && time(m.writtenAt) > time(wordedAt(mark)) && !wasUnread(talk, mark, time(m.writtenAt))) ? undefined : said;
  }

  /**
   * Whether the person moved something of an ask to another day, so that it stays until then. It is over all the same once the
   * agent stops for all that is open in it once more, or its message is gone.
   */
  private postponement({ evidence }: Pick<Talk, 'evidence'>, ask: AskInput, read: WordsRead | null) {
    const { marks, undone } = evidence;
    const { environmentId, nativeThreadId, askId, kind } = ask;
    if (kind === 'failed' || kind === 'request') return null;
    if (!read?.keepsOpen && !this.answers?.isPutOff({ threadId: this.keyOf(environmentId, nativeThreadId), askMessageId: askId })) return null;
    const began = time(ask.content.writtenAt ?? ask.askAt);
    const own = marks.find(({ id }) => id === askId);
    if (own ? !own.streaming && !own.unread && !isAsking(own) : began > undone.after && began <= undone.until) return null;
    const { cardId } = this.asks.get(ask.id) ?? {};
    const card = cardId ? this.store.getCardById(cardId) : null;
    const shown = this.cards.asShown(ask);
    const onCard = card?.askMessageId === askId ? extractDecisionProgress({ ...card, items: shown.items }, card.items, card.body === shown.body).items : {};
    const settled = { ...onCard, ...read?.answered?.items };
    const plainKinds = evidence.plainKinds ?? this.asks.plainKinds(environmentId, nativeThreadId);
    const reports = plainAsks({ ...evidence, plainKinds }, true);
    // An aside or a reminder never takes the place of a question waiting for its day.
    const later = marks.findLast((next) => next.id !== askId && isAsking(next) && next.passing === null &&
      time(next.writtenAt) > began && !reports.has(next) && plainKinds.get(next.id) !== 'repeated_question' &&
      repeatsOpenItems(shown, settled, this.cards.asShown(askIn(next, ask))));
    return { later, card };
  }

  private isPutOff(talk: Pick<Talk, 'evidence'>, ask: AskInput, read: WordsRead | null): boolean {
    const moved = this.postponement(talk, ask, read);
    return !!moved && !moved.later;
  }

  /**
   * What the person's words settle in an ask, and which of their messages do not answer it by the rules on words: those that
   * a plan has read for it or reads now, and one whose words are still on their way. Has the plan read what is new.
   */
  private wordsOf(talk: Talk, ask: AskInput, gone: readonly Aside[]): Weighed {
    const { answers } = this;
    if (!answers || !this.weighsWords(ask)) return NO_WORDS;
    const stored = this.asks.get(ask.id);
    const kept = answers.readFor(this.keyOf(ask.environmentId, ask.nativeThreadId), ask.askId);
    const waits = stored?.status === 'open' && isBehindWords(talk);
    const marks = this.wordsFor(talk, ask, stored, new Set(kept.map(({ messageId }) => messageId)), gone);
    if (!marks.length && !kept.length && !waits) return NO_WORDS;
    const said = stored?.status === 'done' ? this.closedWith(talk, stored) : undefined;
    const read = marks.length ? answers.look({ ...this.asRead(ask), said }, marks.map(this.withTheirAsk(talk, ask))) : null;
    const asides: Aside[] = marks.filter(({ id }) => read?.words.get(id) !== 'rules').map((mark) => ({ id: mark.id, at: time(wordedAt(mark)) }));
    if (stored?.status !== 'open') return { read, asides };
    // After a start T3's list says when the person wrote, before T3 sends the words that were read back then.
    for (const { messageId: id, writtenAt } of kept) if (!marks.some((mark) => mark.id === id)) asides.push({ id, at: time(writtenAt) });
    if (waits) asides.push({ id: '', at: null });
    return { read, asides, waits };
  }

  /**
   * Opens the thread's newest asks again that a message of the person had closed, when that is no answer after all: a plan
   * has read that it leaves them open or moves them to another day, or it never got to the agent. One that they moved comes
   * back also when the agent was done before the plan. `ours` are all messages that are known to be none.
   */
  private takeBack(environmentId: string, held: Thread, evidence: ThreadEvidence, runs: readonly RunStart[], ours: readonly Aside[], gone: readonly Aside[]) {
    const { answers } = this;
    const threadId = held.row.id;
    const key = this.keyOf(environmentId, threadId);
    if (!answers) return;
    for (const ask of this.asks.newestAsks(environmentId, threadId)) {
      if (ask.kind === 'request' || !this.weighsWords(ask)) continue;
      const card = () => (ask.cardId && ask.status === 'done' ? this.store.getCardById(ask.cardId) : null);
      const before = card();
      const closer = before && closedByWords(before)?.said;
      if (!(ours.length || closer || answers.knows(key))) continue;
      // Kept for when T3 does not list the runs of those messages any more.
      for (const { id, at } of this.isReaders(environmentId) ? [] : gone) {
        if (at! >= time(ask.content.writtenAt ?? ask.askAt)) answers.gone(key, id, { askMessageId: ask.askId, writtenAt: new Date(at!).toISOString() });
      }
      const isOver = ask.status === 'done' && ask.resolutionNote === 'superseded_in_t3' && answers.readFor(key, ask.askId).length > 0;
      if (!wasAnswered(ask) && !isOver) continue;
      const { read, asides } = this.wordsOf(held, ask, gone);
      const now = card();
      // What the person wrote since has opened the card again, so its ask is open with it.
      if (now?.status === 'open' && now.reopenedAt && linkedSource(now)?.askId === ask.askId && (before?.status === 'done' || !ask.reopenedAt)) {
        this.reopen(ask);
        continue;
      }
      // The person changed the words since that had closed it, so they are another message, which is read once the card is back.
      const left: Aside[] = closer && !(now && closedByWords(now)) ? [...asides, { id: closer, at: null }] : [...asides];
      const { by, wroteAt } = ask.closure ?? {};
      // More than one message can have settled it, each a part, and those from before it was opened again are not looked at here.
      const isSettled = now?.status === 'done' && hasItems(now) && itemsOf(now).every(({ index }) => extractDecisionProgress(now).items[index]);
      const none = isSettled ? ours : [...ours, ...left];
      const isNone = by ? none.some(({ id }) => id === by)
        : ask.resolutionNote === 'answered_in_t3' ? none.some(({ at }) => at === time(wroteAt)) : this.store.everyReplyLeftOpen(key, ask.askId);
      const isKept = ask.resolutionNote !== 'answered_in_dusk' && this.isPutOff(held, ask, read);
      if (!isKept && (isOver || !isNone || read?.closed || closureOf({ ...ask, kind: ask.kind }, withAsides(evidence, left), held.row.status === 'failed', runs))) continue;
      this.asks.unanswer(ask.id);
      this.cards.bringBack(ask);
    }
  }

  /** Keeps when T3 wrote each of our own messages and form answers on a thread, as soon as T3 shows it. */
  private noteShown(environmentId: string, threadId: string, fromRead = false) {
    const held = this.lookup(environmentId, threadId);
    const { marks } = held?.evidence ?? { marks: [] };
    const key = this.keyOf(environmentId, threadId);
    for (const id of this.store.repliesNotShown(key)) {
      const shown = marks.find((mark) => mark.id === id)?.writtenAt;
      if (shown) this.store.noteReplyWritten(id, shown);
    }
    for (const { requestId, settled } of this.store.answers.notShown(key)) {
      const shown = marks.find((mark) => mark.id === `async-answer:${requestId}`)?.writtenAt;
      if (shown) {
        this.store.answers.noteWritten(key, requestId, shown);
        continue;
      }
      const end = held?.ends.get(requestId)?.end;
      if (end && end.status && end.status !== 'resolved') {
        this.store.answers.noteWritten(key, requestId, '');
        continue;
      }
      if (!fromRead || !held) continue;
      if (end?.status === 'resolved' && end.resolvedAt) {
        this.store.answers.noteWritten(key, requestId, end.resolvedAt);
      } else if (settled && !held.requests.has(requestId) && Number.isFinite(held.evidence.humanAt)) {
        // Limit an unknown pre-upgrade echo that already left the read window to one observed human timestamp.
        this.store.answers.noteWritten(key, requestId, new Date(held.evidence.humanAt).toISOString());
      }
    }
  }

  /** What the cards of a machine's thread call it. */
  private keyOf(environmentId: string, threadId: string): string {
    return environmentId === this.config.t3EnvironmentId ? threadId : scoped(environmentId, threadId);
  }

  /**
   * What T3 calls the message another window sent on this ask in one of these wordings, as long as the agent has
   * written nothing to it. That one can wait behind a run that goes on, with news of that run below it. One that
   * T3 holds back starts with nothing but a new message, so it does not count. Only the last thing said from here
   * on this ask does: after "Red", "Blue" is an answer of its own, whatever came before. `messageId` is what T3
   * calls the one that sets out now.
   */
  sentAlready({ environmentId, threadId, askId }: LinkedSource, messageId: string, { messages, runs }: Projection, wordings: readonly string[]): string | null {
    // In the order they set out, and by T3's times where it shows both. One that it does not show may be on its way.
    const written = ({ id, at }: Aside) => at ?? Date.parse(messages.find((m) => m.id === id)?.createdAt ?? '');
    const last = this.asides(environmentId, threadId).filter((aside) => aside.askId === askId && aside.id !== messageId)
      .reduce<Aside | null>((latest, next) => (latest && written(latest) > written(next) ? latest : next), null);
    const said = messages.find((m) => m.id === last?.id && wordings.some((words) => says(m, words)));
    const run = said && runs.find((r) => r.userMessageId === said.id && (active.has(r.status) || r.status === 'queued') && !isHeld(r));
    if (!run) return null;
    const read = messages.some((m) => m.role === 'assistant' && onRun({ runId: m.runId ?? null, at: time(m.updatedAt) }, { id: run.id, startedAt: run.startedAt ?? null }));
    return read ? null : said.id;
  }

  /** Why the ask of a linked card takes no answer any more, as this inbox knows it, or null while it waits for one. */
  closedAsk(source: Pick<LinkedSource, 'environmentId' | 'threadId' | 'askId'>): string | null {
    const ask = this.asks.get(shownAsk(source));
    return ask?.status === 'open' ? null : ask?.resolutionNote ?? 'superseded_in_t3';
  }

  /**
   * The same, by what T3 says of the thread just now, for an answer that sets out now. The run's own report may
   * take the place of a failed run's ask while the answer is on its way, which is for that run all the same. So
   * only an answer that came in meanwhile closes the ask here, and the read decides the rest. `messageId` is what
   * T3 calls the answer once it has it, so that it is not taken for a message that is there. `bare`: it does not
   * say itself what it is for. The reader of answers hears of what the person wrote since, also when the ask is closed.
   */
  closedBy(source: LinkedSource, messageId: string, bare: boolean): (live: Projection) => string | null {
    const { environmentId, threadId } = source;
    const ask = this.asks.get(shownAsk(source));
    return ({ messages, runs }) => {
      const said: ReturnType<typeof this.wordsNow> = ask ? this.wordsNow(ask, messages.filter(({ id }) => id !== messageId), runs) : NO_WORDS;
      const now = ask && this.asks.get(ask.id);
      // A read holds the newest messages only, so a newer report that came in meanwhile may not be among them.
      const isReplaced = now && isInPassing(now) && now.status === 'done';
      if (!now || now.closure?.answered || isReplaced) return now?.resolutionNote ?? 'superseded_in_t3';
      if (ask.kind === 'failed' && !ask.reopenedAt && runMovedOn(runs, failedRunOf(ask))) return RECOVERED;
      const asides = [...this.asides(environmentId, threadId), ...this.notFor(ask), ...said.asides].filter((aside) => aside.id !== messageId);
      const known = this.evidenceOf(environmentId, threadId) ?? withoutCopies(
        { ...emptyEvidence(), doneRuleFrom: this.store.doneRuleFrom() }, this.asks.copiedAt(environmentId, threadId, new Map()));
      known.plainKinds = this.asks.plainKinds(environmentId, threadId);
      known.waitingPlain = this.asks.standing(environmentId, threadId).some(ordinaryPlain);
      return closedIn(ask, messages, runs, known, asides, bare, said.stays);
    };
  }

  /**
   * The person's messages in a read from just now that do not answer an ask by the rules on words, and whether it stays
   * whatever they say, because they moved something of it to another day.
   */
  private wordsNow(ask: StoredAsk, messages: Projection['messages'], runs: Projection['runs']): Pick<Weighed, 'asides'> & { stays?: boolean } {
    const held = this.lookup(ask.environmentId, ask.nativeThreadId);
    const talk: Talk = { evidence: { ...emptyEvidence(ask.nativeThreadId), ending: held?.evidence.ending }, unseen: null, runStarts: new Map(held?.runStarts),
      runStates: new Map(held?.runStates), unbegun: new Map(held?.unbegun) };
    noteRead(talk.evidence, { messages, runs }, Infinity);
    for (const run of runs) {
      if (run.startedAt) talk.runStarts.set(run.id, run.startedAt);
      talk.runStates.set(run.id, run.status);
      noteBegun(talk, run);
    }
    const gone = this.unheard(ask.environmentId, talk);
    const { read, asides } = this.wordsOf(talk, ask, gone);
    return { asides: [...gone, ...asides], stays: this.isPutOff(talk, ask, read) };
  }

  /** Something besides T3 says now what counts in the thread that cards call by this key, so its asks are weighed again. */
  heard(threadKey: string, found?: { id: string; text: string }) {
    const [, environmentId = this.config.t3EnvironmentId, threadId = threadKey] = /^@([^/]+)\/(.+)$/.exec(threadKey) ?? [];
    const host = this.hosts.get(environmentId);
    if (!host?.threads.has(threadId)) return;
    if (found) {
      const evidence = host.threads.get(threadId)!.evidence;
      const mark = evidence.marks.find((m) => m.id === found.id);
      const digest = endingHash(found.text);
      const { quote: ask, handed } = evidence.ending?.(found.id, digest) ?? {};
      if (ask && mark?.digest === digest && !mark.closing && !mark.unread)
        Object.assign(mark, { text: found.text, plain: { ask, sure: true, offer: false }, discovered: true, handed });
    }
    this.settle(host, [threadId], null);
    if (this.file()) this.onChanged?.();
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
  answered(id: string, note?: string) {
    const ask = this.asks.get(id);
    if (!ask) return;
    if (ask.kind !== 'failed') {
      const card = ask.cardId ? this.store.getCardById(ask.cardId) : null;
      this.asks.answer(id, { answered: true, by: card && closedByWords(card)?.said }, note);
      this.file();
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
    this.file();
  }

  /** The machines that have refused their pairing for a while, as cards that alert: nothing they ask arrives until they are connected again. */
  refused(): InboxCard[] {
    return [...this.hosts.values()].filter(({ adapter }) => adapter.refusedFor(REFUSED_MS)).map(({ adapter }) => signInCard(this.config, adapter));
  }

  /** The plans of every machine in Connections, as its T3 last listed them. */
  plans(): MachinePlans[] {
    return [...this.hosts.values()].map(({ adapter: { host, connectedSince }, providers, plansAt }) =>
      ({ environmentId: host.id, name: host.name, enabled: host.enabled, connected: connectedSince !== null, providers, toldAt: plansAt }));
  }

  /** The card of a signed-out plan, with the way to T3's own page for it while the person opens that machine's threads on the web. */
  private withPlansPage(card: InboxCard): InboxCard {
    const checkId = String(card.metadata.checkId ?? '');
    const machine = planMachine(checkId) ?? (checkId.startsWith('sub-auth:') ? this.config.t3EnvironmentId : '');
    if (this.hosts.get(machine)?.adapter.host.linkOut !== 'web') return card;
    const alert: AlertInfo = { ...alertInfo(card), fix: { text: 'Open Providers in T3', to: 't3-plans', machine } };
    return { ...card, metadata: { ...card.metadata, alert } };
  }

  /**
   * The group a paired machine's thread stands in, for a thread key such as `@machine/thread`.
   * A thread removed from T3 keeps the group it had, so its removal stays out of a hidden one.
   */
  groupOfThread(key: string): string | null {
    for (const [environmentId, host] of this.hosts) {
      const prefix = '@' + environmentId + '/';
      if (!key.startsWith(prefix)) continue;
      const state = host.threads.get(key.slice(prefix.length));
      if (state) return this.place(environmentId, state).groupId;
    }
    return this.removed.get(key) ?? null;
  }

  /** Where a thread stands: its workspace by its title, and the group that the list has it in. */
  private place(environmentId: string, { row }: Thread, groupOf = this.groups()) {
    const workspace = classifyWorkspace(this.config, row.title);
    return { workspace, groupId: groupOf(workspace, { machine: environmentId, id: row.id }) };
  }

  /**
   * The feed the browser may read on its own: no card, thread, run, request or link from a hidden
   * group. Host alerts stay, as in the inbox.
   */
  publicFeed(hiddenGroups: ReadonlySet<string>) {
    const feed = this.feed();
    const hiddenKeys = new Set(feed.workstreams.filter((w) => isHidden(w, hiddenGroups)).map((w) => w.threadId));
    const shown = (environmentId: string, threadId: string) => !hiddenKeys.has(scoped(environmentId, threadId));
    const activeRunsByThread = Object.fromEntries(Object.entries(feed.activeRunsByThread).filter(([key]) => !hiddenKeys.has(key)));
    return {
      ...feed,
      cards: cardsForView(feed.cards, hiddenGroups),
      workstreams: feed.workstreams.filter((w) => !hiddenKeys.has(w.threadId)),
      threads: feed.threads.filter((t) => shown(t.environmentId, t.threadId)),
      requests: feed.requests.filter((r) => shown(r.environmentId, r.nativeThreadId)),
      activeRuns: Object.values(activeRunsByThread),
      activeRunsByThread,
    };
  }

  /**
   * The person's threads on each paired machine, read from memory. The wire filter has already kept only
   * those that are not archived, settled or deleted. A machine turned off in Connections is listed with none,
   * so setup can say it is off.
   */
  threadLists(): MachineThreadList[] {
    const waiting = this.store.listCards('open').filter((card) => this.shows(card))
      .map((card) => (linkedSource(card) ?? this.overTheLink(card))?.environmentId);
    return [...this.hosts.values()].map(({ adapter, threads, listed }) => {
      const own = adapter.host.enabled ? [...threads.values()].filter(({ row }) => !row.isAgents) : [];
      return {
        environmentId: adapter.host.id,
        ...(adapter.host.id === this.config.t3EnvironmentId ? { thisDevice: true } : {}),
        ...(listed ? { arrived: true } : {}),
        label: adapter.host.name,
        state: listState(adapter),
        threads: own.map(({ row }) => ({ id: row.id, title: row.title })),
        waiting: waiting.filter((id) => id === adapter.host.id).length,
        unread: own.filter(({ row, evidence }) => row.latestRunId && !evidence.marks.length).length,
      };
    });
  }

  /** What each machine's T3 says of its projects and threads, an agent's too. One turned off in Connections says nothing. */
  workLists(): MachineWork[] {
    return [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled)
      .map(({ adapter }) => ({ environmentId: adapter.host.id, label: adapter.host.name, ...adapter.work.all }));
  }

  /** Another text as soon as `workLists` says something else. */
  workStamp(): string {
    return JSON.stringify([...this.hosts.values()].map(({ adapter: { host, work }, listed }) => [host.id, host.name, host.enabled, listed, work.revision]));
  }

  /** One thread of those lists, with the name of its machine, without a look at the others. */
  workThread(environmentId: string, id: string): { thread: WorkThread; machine: string } | null {
    const adapter = this.hosts.get(environmentId)?.adapter;
    const thread = adapter?.host.enabled ? adapter.work.thread(id) : null;
    return thread && { thread, machine: adapter!.host.name };
  }

  /** Whether this machine is connected and its T3 looks at this pull request again and again. */
  followsPull(environmentId: string, id: string): boolean {
    const adapter = this.hosts.get(environmentId)?.adapter;
    return adapter !== undefined && adapter.host.enabled && adapter.connectedSince !== null && adapter.work.follows(id);
  }

  /** What a thread is called and the project that it is in, as its machine says now. */
  threadNow(environmentId: string, thread: string): ReturnType<WorkList['threadNow']> {
    return this.hosts.get(environmentId)?.adapter.work.threadNow(thread) ?? null;
  }

  /** The stream already excludes other people's threads. Check again before sending any words to a plan. */
  endings(): Ending[] {
    const groupOf = this.groups();
    const due: Ending[] = [];
    for (const [machine, host] of this.hosts) {
      if (!host.adapter.host.enabled || host.adapter.status !== 'online') continue;
      for (const [id, state] of host.threads) {
        const last = state.evidence.marks.at(-1);
        if (!last?.digest || !Number.isFinite(last.at) || !last.length || last.closing || last.unread ||
          (last.plain && !last.plain.offer && time(last.writtenAt) >= (state.evidence.plainSince ?? -Infinity)) ||
          last.at < Date.now() - PLAIN_MS || state.evidence.ending?.(last.id, last.digest) !== undefined) continue;
        const threadId = this.keyOf(machine, id);
        const place = this.place(machine, state, groupOf);
        const runId = state.row.latestRunId;
        let checked: Message | undefined;
        const current = () => {
          const now = this.hosts.get(machine)?.threads.get(id);
          if (!now || this.hosts.get(machine) !== host || host.adapter.status !== 'online' || !host.adapter.host.enabled) return false;
          const { row, evidence, requests } = now;
          const message = evidence.marks.at(-1);
          return message?.id === last.id && message.digest === last.digest && !row.isAgents && !lasts(row.snoozedUntil)
            && !row.archivedAt && !row.settledAt && !row.deletedAt && row.latestRunId === runId
            && (row.status === 'completed' || (row.status === 'idle' && !!row.latestRunCompletedAt))
            && !row.activeRunId && !atWork(now) && !now.behind.size
            && now.requestsKnown && !requests.size && !row.pendingRuntimeRequest && !now.unnamedSignIns.size && !now.signIns.size
            && evidence.humanAt <= last.at && evidence.formAt <= last.at && !isTakenBack(now, message)
            && onRun(message, latestRun(now)) && !isForAgent(message, evidence.marks.slice(0, -1).reverse())
            && isOperatorRootThread(this.config, row) && isDeepStrictEqual(place, this.place(machine, now));
        };
        if (!current()) continue;
        due.push({ threadId, ...place, id: last.id, digest: last.digest, at: last.at, current,
          contains: (quote) => Boolean(checked?.text.includes(quote)),
          conversation: async () => {
            const live = await host.adapter.read(id);
            const { thread, runs, runtimeRequests } = live;
            const messages = inOrder(live);
            const end = messages.at(-1);
            if (!thread || thread.id !== id || thread.title !== state.row.title || thread.archivedAt || thread.settledAt || thread.deletedAt ||
              !isOperatorRootThread(this.config, { ...state.row, ...thread }) || runtimeRequests.some((r) => r.status === 'pending') ||
              runs.some((r) => active.has(r.status) || r.status === 'queued' || (r.id === runId && r.status !== 'completed') ||
                (r.id !== runId && time(r.startedAt) > last.at)) || end?.id !== last.id || end.role !== 'assistant' ||
              end.streaming || endingHash(end.text) !== last.digest || (end.runId && end.runId !== runId)) return null;
            const sender = messages.findLast((m) => m.role === 'user' && (!end.runId || !m.runId || m.runId === end.runId));
            if (sender && (sender.linkedSender || (sender.senderThreadId && sender.senderThreadId !== id) ||
              (sender.createdBy === 'agent' && sender.senderThreadId !== id))) return null;
            checked = end;
            const page = messages.filter((m) => m.role !== 'system').slice(-MOST.messages).map((m) => ({
              id: m.id, role: m.role, createdAt: m.createdAt ?? m.updatedAt, createdBy: m.createdBy ?? null,
              byProgram: m.scheduledTaskId || m.senderThreadId || m.linkedSender || m.idleCompaction ? true as const : undefined,
              text: readableText(m.role === 'user' ? withoutReplyContext(m.text) : m.text),
            }));
            const { shown, unknownPrevious, earlier } = await readingSteps(host.adapter.reader(id), page);
            // A tool result after the ending cannot replace the message being checked.
            return withSteps(page, shown, false).map((m) => ({
              id: m.id, by: m.role === 'assistant' ? 'agent' : m.createdBy === 'user' && !m.byProgram ? 'person' : 'other',
              text: m.text, at: m.createdAt, unknownPrevious: unknownPrevious.has(m.id),
              askedForSecret: asksForAccessBefore(earlier.get(m.id) ?? []),
            }));
          },
          found: () => {
            const now = host.threads.get(id)!;
            if (checked) noteMessage(now.evidence, checked);
            this.heard(threadId);
          },
        });
      }
    }
    return due;
  }

  /** When something happened last in each of these threads and whether its agent works now, by the name that a card has for it. */
  activityOf(names: Iterable<string>): Map<string, { at: string; isRunning: boolean }> {
    const found = new Map<string, { at: string; isRunning: boolean }>();
    for (const name of names) {
      const [, environmentId = this.config.t3EnvironmentId, threadId = name] = /^@([^/]+)\/(.+)$/.exec(name) ?? [];
      const thread = this.hosts.get(environmentId)?.threads.get(threadId);
      if (thread) found.set(name, { at: thread.row.updatedAt, isRunning: statusOf(thread, false) === 'running' });
    }
    return found;
  }

  /** How far each of the person's own threads is, by machine. What an agent's thread says is for that agent. */
  lastWords(): MachineWords[] {
    return [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled).map(({ adapter, threads, listed }) => ({
      environmentId: adapter.host.id, label: adapter.host.name, state: listState(adapter), arrived: listed,
      threads: [...threads.values()].filter(({ row }) => !row.isAgents).map(({ row, evidence: { marks, humanAt, undone } }) => {
        const said = lastSaid(marks);
        return {
          id: row.id, title: row.title, isSnoozed: lasts(row.snoozedUntil), isRunning: Boolean(row.activeRunId), undone,
          said: said && { id: said.id, at: said.finishedAt, isDone: saysDone(said) },
          wroteAt: marks.reduce((at, mark) => (mark.human ? Math.max(at, mark.at) : at), humanAt),
        };
      }),
    }));
  }

  /** The asks that the Inbox shows now, the most urgent first, each with the machine and the thread it came from. */
  openAsks(): { environmentId: string; threadId: string; card: InboxCard }[] {
    return this.asksAmong(this.store.listCards('open'));
  }

  /** The same for the asks that the person put off. */
  putOffAsks(): { environmentId: string; threadId: string; card: InboxCard }[] {
    return this.asksAmong(this.store.listCards('snoozed'));
  }

  private asksAmong(cards: readonly InboxCard[]): { environmentId: string; threadId: string; card: InboxCard }[] {
    const localId = this.config.t3EnvironmentId;
    const active = this.hosts.get(localId)?.adapter.host.enabled ?? true;
    return cards.flatMap((card) => {
      if (!this.shows(card)) return [];
      const source = linkedSource(card);
      if (source) return [{ environmentId: source.environmentId, threadId: source.threadId, card }];
      return card.threadId && card.source !== 'health' && active && this.ownCard(card, localId) ? [{ environmentId: localId, threadId: card.threadId, card }] : [];
    });
  }

  /** A stored card as a page gets it. Only a linked one and one of a sign-in are different. */
  asShown(card: InboxCard): InboxCard {
    return linkedSource(card) ? this.tagged(card)
      : card.threadId ? this.withWords(card, { environmentId: this.config.t3EnvironmentId, threadId: card.threadId }) : card;
  }

  /** A linked card as the page shows it: with the name and the connection its machine has now. */
  private tagged(card: InboxCard, threadId?: string): InboxCard {
    const source = linkedSource(card)!;
    const adapter = this.hosts.get(source.environmentId)?.adapter;
    const info = adapter ? tags(adapter) : { environmentId: source.environmentId, environmentName: source.environmentName,
      environmentKind: source.environmentKind, activeRoute: null, stale: false, linkOut: 'app' as const };
    return this.withWords({ ...info, ...card, threadId: threadId ?? scoped(source.environmentId, source.threadId),
      metadata: { ...card.metadata, environment: {
        ...source, ...info, signIn: false, thisDevice: source.environmentId === this.config.t3EnvironmentId } } }, source);
  }

  /**
   * The card of a sign-in with what that asks for, while it waits, and with how it is answered from here. The history
   * reader hides parts of it, so the link's words go first, and only those take an answer.
   */
  private withWords(card: InboxCard, { environmentId, threadId }: Pick<LinkedSource, 'environmentId' | 'threadId'>): InboxCard {
    const adapter = this.hosts.get(environmentId)?.adapter;
    const held = this.lookup(environmentId, threadId);
    if (!linkedSource(card)) {
      const eligible = Boolean(
        adapter?.paired && adapter.host.enabled && held &&
        !held.row.archivedAt && !held.row.deletedAt && !held.row.parentThreadId && !held.row.lineage?.parentThreadId && !held.row.isAgents &&
        eligibleThread(this.config, threadId, held.row.title)
      );
      const liveTitle = eligible ? held!.row.title : null;
      const latest = eligible ? held!.row.latestVisibleMessage : null;
      const liveBody = latest && latest.role === 'assistant' && card.askMessageId && latest.id === card.askMessageId ? latest.text : null;
      card = cleanMaskedCard(card, liveTitle, liveBody);
    }
    const signIn = card.status === 'open' || card.status === 'snoozed' ? signInOf(card) : null;
    if (!signIn) return card;
    const now = held?.signIns.get(signIn.id);
    const kept = signIn.kind === 'machine' ? null : !adapter?.paired ? 'not_connected' : adapter.canReply ? null : 'read_only';
    const isAway = signIn.kind === 'secret' && !kept && !adapter?.spoke;
    const t3SignIn: CardSignIn = { ...signIn, ...(now && { words: now.words }), ...(kept ? { kept } : now?.form && { form: now.form }), ...(isAway && { isAway }) };
    return { ...card, metadata: { ...card.metadata, t3SignIn } };
  }

  /**
   * Those threads of every machine that pass, `key` being what the drafts of a thread call it. Only those are
   * put together, because a click waits for them.
   */
  liveThreads(passes: (thread: { key: string; title: string }) => boolean): LiveThread[] {
    const waiting = new Set(this.onList().map((card) => {
      const { environmentId, threadId } = linkedSource(card)!;
      return scoped(environmentId, threadId);
    }));
    const groupOf = this.groups();
    return [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled).flatMap(({ adapter, threads }) => {
      const { environmentId, environmentName, stale } = tags(adapter);
      const isThisDevice = environmentId === this.config.t3EnvironmentId;
      const key = (id: string) => (isThisDevice ? id : scoped(environmentId, id));
      return [...threads.values()].filter(({ row }) => passes({ key: key(row.id), title: row.title })).map((state) => {
        const { row } = state;
        const threadId = scoped(environmentId, row.id);
        return {
          threadId, nativeThreadId: row.id, title: row.title, ...this.place(environmentId, state, groupOf),
          status: statusOf(state, waiting.has(threadId)), threadLink: link(environmentId, row.id), lastActivityAt: row.updatedAt,
          offline: stale ? environmentName : null, isThisDevice,
        };
      });
    });
  }

  feed() {
    const groupOf = this.groups();
    const cards = this.onList().map((card) => this.tagged(card));
    const byThread = new Map<string, InboxCard[]>();
    for (const card of cards) byThread.set(card.threadId!, [...(byThread.get(card.threadId!) ?? []), card]);
    const workstreams: Workstream[] = [];
    const activeRunsByThread: Record<string, ActiveRunInfo> = {};
    const enabled = [...this.hosts.values()].filter(({ adapter }) => adapter.host.enabled);
    const providers = enabled.flatMap(({ adapter, providers }) => providers.map((p) => ({ ...p, ...tags(adapter) })));
    const threads = enabled.flatMap(({ adapter, threads }) => {
      const info = tags(adapter);
      if (adapter.status === 'sign_in') {
        const card = signInCard(this.config, adapter);
        cards.push({ ...card, groupId: groupOf(card.workspace) });
      }
      return [...threads.values()].map((state) => {
        const row = state.row;
        const threadId = scoped(info.environmentId, row.id);
        const threadLink = link(info.environmentId, row.id);
        const source = { ...info, threadLink, nativeThreadId: row.id };
        const requests = [...state.requests.values()].map((r) => ({ ...r, ...source }));
        const open = byThread.get(threadId) ?? [];
        // While a message waits, the row tells of the turn it will start, and names the one that runs.
        const waits = row.status === 'queued';
        // A run that waits for the person's answer does not work.
        const activeRun = row.activeRunId && (waits || active.has(row.status)) && !requests.length ? {
          ...source, runId: row.activeRunId, status: waits || row.status === 'running' || row.status === 'waiting'
            ? 'running' as const : 'starting' as const,
          startedAt: (waits ? state.runStarts.get(row.activeRunId) : row.latestRunStartedAt) ?? row.updatedAt, provider: row.providerInstanceId,
        } : null;
        if (activeRun) activeRunsByThread[threadId] = activeRun;
        workstreams.push({
          ...source, id: threadId, threadId, title: row.title, ...this.place(info.environmentId, state, groupOf),
          status: statusOf(state, open.length > 0),
          activeProvider: row.providerInstanceId, activeModel: row.modelSelection.model, lane: 'unknown',
          blockedOnMeCount: open.length, blockedOnMeSummary: open.map((card) => card.summary),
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
    const askId = askOf(card);
    if (!card.threadId || !askId) return true;
    return !this.asks.openHolders(card.threadId, askId)
      .some((id) => id !== localId && this.hosts.get(id)?.adapter.host.enabled);
  }

  /**
   * On how many threads an agent wrote something since the person's last message that cannot be read, so that a
   * question may be missing. What an agent says in a thread of its own is not for the person. The history reader counts
   * those of this computer itself, and its number, `byReader`, is the one that counts for them. That the person wrote can
   * stand in T3's list alone, when so much followed that no read holds their message.
   */
  private threadsUnread(byReader: number, hiddenGroups: ReadonlySet<string>): number {
    const own = byReader || localHistoryState(this.config) === 'readable' ? this.config.t3EnvironmentId : null;
    const groupOf = this.groups();
    return byReader + [...this.hosts].filter(([id, { adapter }]) => id !== own && adapter.host.enabled)
      .flatMap(([id, { threads }]) => [...threads.values()].filter((state) => {
        const { marks, humanAt } = state.evidence;
        const last = marks.findLastIndex((m) => m.unread);
        return !state.row.isAgents && last >= 0 && last > marks.findLastIndex((m) => m.human) && marks[last].at >= humanAt &&
          !isHidden(this.place(id, state, groupOf), hiddenGroups);
      })).length;
  }

  /**
   * Adds what every machine reports to a snapshot of the local store. `base` already leaves hidden
   * groups out, so the live rows leave them out too. Otherwise a hidden thread would pass for one
   * the store has not read yet, and come straight back.
   */
  merge(base: DashboardSnapshot, hiddenGroups: ReadonlySet<string>): DashboardSnapshot {
    // The closed cards of machines that were removed still name them.
    if (!this.hosts.size) return { ...base, cards: base.cards.map((c) => this.asShown(c)) };
    const localId = this.config.t3EnvironmentId;
    const here = this.hosts.get(localId);
    const local = here?.adapter;
    const active = local?.host.enabled ?? true;
    const localTags = local ? tags(local) : {
      environmentId: localId, environmentName: 'This device', environmentKind: 'desktop', activeRoute: 'local', stale: false,
    };
    // What the history reader brings is as T3 has it, whether the link is there or not.
    const stale = localTags.stale && localHistoryState(this.config) !== 'readable';
    const localMeta = (id: string) => ({ ...localTags, stale, threadLink: link(localId, id) });
    const listed = new Set(base.workstreams.map((w) => w.threadId));
    // The store counted every open card, also those of machines that are off and of threads snoozed in T3.
    const away = this.store.listCards('open').filter((c) => !this.shows(c));
    const off = new Set(away.map((c) => c.id));
    // That a run failed and why is known over the link alone, also of an ask that the history reader filed.
    const failures = this.asks.failures(localId);
    const cards = base.cards.flatMap((c) => {
      if (off.has(c.id) || (c.status === 'snoozed' && !this.shows(c))) return [];
      const source = linkedSource(c);
      if (source) {
        // A thread of this device goes by the ID it is listed under.
        return [this.tagged(c, source.environmentId === localId && active && listed.has(source.threadId) ? source.threadId : undefined)];
      }
      if (c.source === 'health') return [this.withPlansPage(c)];
      if (!c.threadId) return [c];
      return active && this.ownCard(c, localId)
        ? [this.withWords({ ...c, ...localMeta(c.threadId),
          metadata: { ...c.metadata, ...failures.get(c.threadId + '/' + c.askMessageId) } }, { environmentId: localId, threadId: c.threadId })] : [];
    });
    const feed = this.feed();
    const added = cardsForView(feed.cards.filter(isHostAlert), hiddenGroups);
    const liveStreams = outsideHidden(feed.workstreams, hiddenGroups);
    const byId = new Map(liveStreams.map((w) => [w.threadId, w]));
    const activeRunsByThread: Record<string, ActiveRunInfo> = Object.fromEntries(
      liveStreams.flatMap((w) => w.activeRun ? [[w.threadId, w.activeRun]] : []));
    if (active) {
      for (const [id, run] of Object.entries(base.activeRunsByThread ?? {})) {
        activeRunsByThread[id] = { ...run, ...localMeta(id) };
      }
    }
    const asleep = new Set(away.map((c) => c.threadId));
    const workstreams = active ? base.workstreams.map((stored) => {
      const w = asleep.has(stored.threadId) ? waitingOn(stored, cards) : stored;
      const key = scoped(localId, w.threadId);
      const current = byId.get(key);
      const heldStream = local?.paired && local.host.enabled ? here?.threads.get(w.threadId) : undefined;
      const liveTitle = heldStream && !heldStream.row.archivedAt && !heldStream.row.deletedAt && !heldStream.row.parentThreadId && !heldStream.row.lineage?.parentThreadId && !heldStream.row.isAgents && eligibleThread(this.config, w.threadId, heldStream.row.title)
        ? heldStream.row.title : null;
      const title = hasMaskedLink(w.title) ? cleanMaskedText(w.title, liveTitle) : w.title;
      const original = { ...w, ...(title !== w.title && { title }), ...localMeta(w.threadId) };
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
        // The history reader does not look again for each helper that comes or goes.
        runningWorkersCount: here!.threads.get(w.threadId)?.row.runningSubagentCount ?? w.runningWorkersCount,
        status: w.blockedOnMeCount ? w.status : current.status,
      };
    }) : [];
    const localStreams = new Set(workstreams.map((w) => w.threadId));
    const streams = liveStreams.filter((w) => !(w.threadId.startsWith('@' + localId + '/') &&
      localStreams.has(w.threadId.slice(localId.length + 2))));
    const open = [...cards, ...added].filter((c) => c.status === 'open');
    const counts = { ...base.counts, needsYou: open.length, urgent: open.filter((c) => c.priority === 'urgent').length,
      buried: open.filter((c) => c.buriedTurns > 0).length };
    const contextVisibility = base.contextVisibility && {
      ...base.contextVisibility,
      contexts: base.contextVisibility.contexts.map((context) => ({
        ...context,
        activeItemCount: context.activeItemCount - away.filter((c) => c.groupId === context.contextId).length,
      })),
    };
    // The history reader lists the projects of this computer alone, and a thread starts in those through the `t3` command.
    const projects = [...(active && !local?.startsThreads ? base.projects : []),
      ...outsideHidden(this.projects(), hiddenGroups)];
    const threadsUnread = this.threadsUnread(base.t3Coverage?.threadsUnread ?? 0, hiddenGroups);
    const read = base.t3Coverage ?? { threadsScanned: 0, threadsOmitted: 0, messageWindowsTruncated: 0 };
    const t3Coverage = threadsUnread ? { ...read, incomplete: true, threadsUnread } : base.t3Coverage;
    // The machines' lists ride along for the browser. They are not part of the stored snapshot type.
    const result = {
      ...base, t3Coverage, counts, contextVisibility, cards: [...cards, ...added], workstreams: [...workstreams, ...streams],
      activeRunsByThread, projects,
      environments: feed.environments, environmentProviders: feed.providers, environmentSubscriptions: feed.subscriptions,
    };
    return result;
  }
}
