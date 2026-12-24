import type { Store } from '../../db.js';
import { cutText } from '../../long-texts.js';
import type { EnvironmentAggregator, LastWords, MachineWords } from '../../t3-host/aggregator.js';
import { saysDone, time, type MessageMark } from '../../t3-host/asks.js';
import { scoped } from '../../t3-host/linked-cards.js';
import type { Ending } from '../../t3-host/types.js';
import type { FinishedWork, FoundWorkstreamDetail } from '../../types.js';
import { DAY } from '../found/facts.js';
import { firstLook } from './first-look.js';
import { headOf, lineOf, LOOK_CHARS, URL_CHARS, WHAT_CHARS } from './report.js';
import { FinishedStore, pieceId, type StoredPiece } from './store.js';

/*
 * Knows what agents have finished for the person, and what of it still waits for their look. The plan says whether something
 * is finished. For what it has not read yet, and without a plan, the first look goes by what T3 saw and what the agent names.
 */

/** What nobody looked at for so long is no news any more. */
const STANDS_MS = 14 * DAY;
/** How much of what is over the detail of a workstream names. */
const MOST_BEFORE = 10;
const REPORT_CHARS = 200_000;
/** T3 is asked again after this long for what it could not say yet, and each time after twice as long. */
const AGAIN_MS = 2_000;
const AGAIN_MOST_MS = 600_000;

/** What the plan says of a conversation. */
export interface PlanWord {
  /** The newest message of the agent that it has read. */
  upTo: string;
  /** What is finished there, and in which message the agent says so. */
  finished: (Pick<FinishedWork, 'what' | 'look' | 'url' | 'at'> & { messageId: string }) | null;
}

export interface FinishedDependencies {
  store: Pick<Store, 'db'>;
  /** The ID of T3 on this computer. The calls under `/api/threads` take its threads without it. */
  here: () => string;
  threads: Pick<EnvironmentAggregator, 'lastWords' | 'openAsks'> & { ending: (environmentId: string, threadId: string) => Promise<Ending> };
  /** What the plan said of a thread. Nothing while it has not read it. */
  told?: (environmentId: string, threadId: string) => PlanWord | undefined;
  /** Something was finished, or turned out not to be. */
  changed: () => void;
  warn?: (err: unknown) => void;
}

/** A piece of work that waits for the person's look, with its thread as `<environmentId>:<threadId>`. */
export interface StandingPiece {
  ref: string;
  piece: FinishedWork;
}

type Thread = LastWords & { environmentId: string; machine: string };
/** When the newest ask of a thread came, and with which message. */
type Ask = { at: number; messageId: string | null };
const refOf = (environmentId: string, threadId: string) => `${environmentId}:${threadId}`;
const refOfPiece = ({ environmentId, threadId }: StoredPiece) => refOf(environmentId, threadId);
const isOld = (at: string) => Date.now() - time(at) >= STANDS_MS;

/** Whether a piece no longer waits: the person wrote there or went back to before it, or the agent asked something after it or along with it. */
function isOver({ at, messageId }: Pick<StoredPiece, 'at' | 'messageId'>, { wroteAt, undone: { after, until } }: Thread, ask: Ask | undefined): boolean {
  const saidAt = time(at);
  return wroteAt > saidAt || (saidAt > after && saidAt <= until) || (ask !== undefined && (ask.at > saidAt || ask.messageId === messageId));
}

export class Finished {
  private readonly store: FinishedStore;
  /** What the machines said at the last look, and their threads by `<environmentId>:<threadId>`. */
  private machines: ReadonlyMap<string, MachineWords> = new Map();
  private threads: ReadonlyMap<string, Thread> = new Map();
  /** What stands, as it is stored. */
  private known?: readonly StoredPiece[];
  /** What T3 was asked for and when it may be asked again: how a thread came to its newest message, or what the message of a piece says. */
  private readonly asked = new Map<string, { messageId: string; isRunning: boolean; tries: number; again: number }>();
  /** The threads that T3 is asked about now, by machine. */
  private readonly due = new Map<string, Set<string>>();
  /** What the plan said of each thread when it was last taken in. */
  private readonly heard = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private wakesAt = Infinity;
  private isStopped = false;

  constructor(private readonly deps: FinishedDependencies) {
    this.store = new FinishedStore(deps.store.db);
  }

  /** Takes in what the threads say now. What only T3 knows is asked after that. */
  look(): void {
    if (this.isStopped) return;
    const machines = this.deps.threads.lastWords();
    this.machines = new Map(machines.map((one) => [one.environmentId, one]));
    // Where no person ever wrote, an agent works for somebody else.
    this.threads = new Map(machines.flatMap(({ environmentId, label, threads }) => threads.filter(({ wroteAt }) => wroteAt > -Infinity)
      .map((one) => [refOf(environmentId, one.id), { ...one, environmentId, machine: label }] as const)));
    const asks = this.asks();
    for (const [ref, thread] of this.threads) this.hear(ref, thread, asks.get(ref));
    for (const piece of this.stored()) {
      const [ref, thread] = [refOfPiece(piece), this.threads.get(refOfPiece(piece))];
      if (thread && isOver(piece, thread, asks.get(ref))) this.end(piece.id);
      else if (thread && !piece.hasReport && this.isDue(piece.id, piece.messageId, thread)) this.ask(ref, thread);
    }
    for (const [ref, thread] of this.threads) {
      if (this.isNew(thread, asks.get(ref)) && this.isDue(ref, thread.said!.id, thread)) this.ask(ref, thread);
    }
  }

  /** To call before the store closes. */
  stop(): void {
    this.isStopped = true;
    clearTimeout(this.timer);
  }

  /** What waits for the person's look, the newest first. */
  standing(): StandingPiece[] {
    return this.stored().filter((piece) => this.isShown(piece)).map((piece) => ({ ref: refOfPiece(piece), piece: this.asWork(piece) }));
  }

  /** The same for the detail of a workstream with these threads, with all that the agents wrote, and what is over there. */
  detail(refs: readonly string[]): Pick<FoundWorkstreamDetail, 'finished' | 'finishedBefore'> {
    const all = this.store.of(refs);
    const stands = (piece: StoredPiece) => !piece.seenAt && !piece.endedAt && this.isShown(piece);
    return {
      finished: all.filter(stands).map((piece) => ({ ...this.asWork(piece), report: this.store.report(piece.id) })),
      finishedBefore: all.filter((piece) => !stands(piece)).slice(0, MOST_BEFORE).map((piece) => this.asWork(piece)),
    };
  }

  /** The person says that a piece looks good. One that is over needs no word of theirs. */
  see(id: string): void {
    if (this.stored().some((piece) => piece.id === id)) this.write((store) => store.see(id, new Date().toISOString()));
  }

  /** Takes that back. The next look says whether the piece is over by now. */
  unsee(id: string): void {
    this.write((store) => store.see(id, null));
  }

  /** All that the person said looks good. */
  seen(): string[] {
    return this.store.seen();
  }

  /** A piece that was finished once, and what its thread goes by here. */
  find(id: string): { piece: StoredPiece; thread: string } | null {
    const piece = this.store.get(id);
    // Of one whose machine was disconnected nothing is known any more.
    return piece?.what ? { piece, thread: this.threadOf(piece) } : null;
  }

  /**
   * Whether the agent has finished something newer than this piece, by the newest message of it that T3 has just now. As long
   * as nobody can say what a newer report is worth, it counts: what the person writes there would take it off the list unseen.
   */
  hasNewer(piece: StoredPiece, said: MessageMark | null): boolean {
    const ref = refOfPiece(piece);
    if (this.store.of([ref])[0]?.id !== piece.id) return true;
    if (!said || !saysDone(said) || said.id === piece.messageId || time(said.finishedAt) <= time(piece.at)) return false;
    const asked = this.asked.get(ref);
    const isJudged = this.deps.told?.(piece.environmentId, piece.threadId)?.upTo === said.id || (asked?.messageId === said.id && asked.again === Infinity);
    return !isJudged;
  }

  /** The person answered it, or it is over in another way. */
  end(id: string): void {
    this.write((store) => store.end(id, new Date().toISOString()));
  }

  /** A machine was disconnected. When it comes back, all of it is asked and heard anew. */
  forget(environmentId: string): void {
    this.write((store) => store.forget(environmentId));
    this.asked.clear();
    this.heard.clear();
  }

  private write(change: (store: FinishedStore) => void): void {
    this.known = undefined;
    change(this.store);
  }

  private stored(): readonly StoredPiece[] {
    return this.known ??= this.store.standing();
  }

  /** While its thread is put away in T3, settled there or archived, a piece waits for nobody. Before a machine sent its list, nobody knows. */
  private isShown(piece: StoredPiece): boolean {
    const [machine, thread] = [this.machines.get(piece.environmentId), this.threads.get(refOfPiece(piece))];
    if (!machine || isOld(piece.at)) return false;
    return thread ? !thread.isSnoozed : !machine.arrived;
  }

  private threadOf({ environmentId, threadId }: StoredPiece): string {
    return environmentId === this.deps.here() ? threadId : scoped(environmentId, threadId);
  }

  private asWork(piece: StoredPiece): FinishedWork {
    const { id, environmentId, threadId, what, look, url, at, by } = piece;
    const thread = this.threads.get(refOfPiece(piece));
    return {
      id, threadId: this.threadOf(piece), thread: thread?.title ?? piece.thread,
      link: `t3-thread://v2/${environmentId}/${threadId}`, machine: thread?.machine ?? piece.machine, what, look, url, at, by,
    };
  }

  /** The newest ask of each thread. That a run failed is none: its agent asked nothing. */
  private asks(): ReadonlyMap<string, Ask> {
    const asks = new Map<string, Ask>();
    for (const { environmentId, threadId, card } of this.deps.threads.openAsks()) {
      const [ref, at] = [refOf(environmentId, threadId), time(card.askCreatedAt)];
      if (card.kind !== 'failed_run' && at > (asks.get(ref)?.at ?? -Infinity)) asks.set(ref, { at, messageId: card.askMessageId ?? null });
    }
    return asks;
  }

  /** Whether an agent says here that it is done, and nobody has said yet whether something is finished. */
  private isNew(thread: Thread, ask: Ask | undefined): boolean {
    const { said, environmentId, id: threadId } = thread;
    return Boolean(said?.isDone) && !isOld(said!.at) && !isOver({ at: said!.at, messageId: said!.id }, thread, ask) &&
      this.deps.told?.(environmentId, threadId)?.upTo !== said!.id && !this.store.get(pieceId(environmentId, threadId, said!.id));
  }

  /** Whether T3 may be asked for this now. When it is too early, the next look is at the right time. What was missing can come with the end of the run. */
  private isDue(what: string, messageId: string, { isRunning }: Thread): boolean {
    const before = this.asked.get(what);
    if (before?.messageId !== messageId || before.again <= Date.now() || (before.again < Infinity && before.isRunning !== isRunning)) return true;
    this.wake(before.again);
    return false;
  }

  /** Has T3 asked how a thread came to its newest message. A machine that is away is asked once it is back, and says so then. */
  private ask(ref: string, { environmentId }: Thread): void {
    if (this.machines.get(environmentId)?.state !== 'read') return;
    const due = this.due.get(environmentId);
    if (due) return void due.add(ref);
    this.due.set(environmentId, new Set([ref]));
    this.read(environmentId).catch((err: unknown) => this.deps.warn?.(err)).finally(() => this.due.delete(environmentId));
  }

  /** Asks a machine about these threads one after the other. After a start there can be a hundred. */
  private async read(environmentId: string): Promise<void> {
    const due = this.due.get(environmentId)!;
    for (const ref of due) {
      const id = this.threads.get(ref)?.id;
      const ending = id === undefined ? null : await this.deps.threads.ending(environmentId, id).catch(() => null);
      if (this.isStopped) return;
      due.delete(ref);
      // It can have left the list while T3 was asked, and more can have been said there.
      const thread = this.threads.get(ref);
      if (thread) this.take(ref, thread, ending);
    }
  }

  /** Takes in what T3 answered. Without an answer it is asked again. */
  private take(ref: string, thread: Thread, ending: Ending | null): void {
    const messageOf = (messageId: string) => ending?.messages.find(({ id }) => id === messageId);
    for (const { id, messageId } of this.stored().filter((piece) => !piece.hasReport && refOfPiece(piece) === ref)) {
      const text = messageOf(messageId)?.text;
      this.note(id, messageId, thread, !text);
      if (text) this.write((store) => store.keepReport(id, cutText(text, REPORT_CHARS)));
    }
    const ask = this.asks().get(ref);
    if (!this.isNew(thread, ask)) return;
    const { environmentId, id: threadId, wroteAt, said } = thread;
    const known = { threadId, wroteAt, pieceAt: time(this.store.of([ref])[0]?.at), readTo: this.deps.told?.(environmentId, threadId)?.upTo };
    const found = ending && messageOf(said!.id) ? firstLook(ending, known, Date.now()) : 'later';
    this.note(ref, said!.id, thread, found === 'later');
    // It can stand in a message from before the newest one.
    if (!found || found === 'later' || isOld(found.at) || isOver(found, thread, ask)) return;
    this.file(thread, { ...found, what: headOf(found.text), look: null, by: 'rule' }, cutText(found.text, REPORT_CHARS));
  }

  /** Remembers that T3 was asked for this, and that it has more to say `later`. */
  private note(what: string, messageId: string, { isRunning }: Thread, later: boolean): void {
    const before = this.asked.get(what);
    const tries = before?.messageId === messageId && before.isRunning === isRunning ? before.tries + 1 : 1;
    const again = later ? Date.now() + Math.min(AGAIN_MS * 2 ** (tries - 1), AGAIN_MOST_MS) : Infinity;
    this.asked.set(what, { messageId, isRunning, tries, again });
    this.wake(again);
  }

  /** Looks again then, also when no machine has any news. */
  private wake(at: number): void {
    if (this.isStopped || at >= this.wakesAt) return;
    clearTimeout(this.timer);
    this.wakesAt = at;
    this.timer = setTimeout(() => {
      this.wakesAt = Infinity;
      this.look();
    }, at - Date.now()).unref();
  }

  /** Takes in the word of the plan. It counts more than the first look, for all that it has read. */
  private hear(ref: string, thread: Thread, ask: Ask | undefined): void {
    const told = this.deps.told?.(thread.environmentId, thread.id);
    if (!told) return;
    const word = JSON.stringify(told);
    if (this.heard.get(ref) === word) return;
    this.heard.set(ref, word);
    const { upTo, finished } = told;
    const guessed = () => this.stored().find((piece) => piece.by === 'rule' && refOfPiece(piece) === ref && piece.messageId !== finished?.messageId
      && [thread.said?.id, piece.messageId].includes(upTo));
    // The one before a wrong guess stands again, and can be a wrong guess too.
    for (let guess = guessed(); guess; guess = guessed()) {
      const { id } = guess;
      this.write((store) => store.drop(id));
      this.deps.changed();
    }
    if (finished && !isOld(finished.at) && !isOver(finished, thread, ask)) this.file(thread, { ...finished, by: 'plan' }, null);
  }

  private file(thread: Thread, piece: Pick<StoredPiece, 'messageId' | 'at' | 'url' | 'look' | 'by'> & { what: string | null }, report: string | null): void {
    const { environmentId, id: threadId, title, machine } = thread;
    const { messageId, at, url, look, by } = piece;
    this.write((store) => store.file({
      environmentId, threadId, messageId, machine, thread: title, what: lineOf(piece.what ?? title, WHAT_CHARS) || 'Done', look: look && lineOf(look, LOOK_CHARS),
      url: url && url.length <= URL_CHARS ? url : null, at, by,
    }, report, new Date().toISOString()));
    this.deps.changed();
  }
}
