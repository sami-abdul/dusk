import { ASKED_AGAIN } from '../activity.js';
import { READER_BOUNDS, localHistoryState, type LocalHistoryState } from '../adapters/t3-history.js';
import type { WordsRead } from '../answers/reader.js';
import { closingCard, doneByWords, passingFingerprint, plainLines, readClosingAsk, readPlainQuestion, withItems, type ClosingAsk } from '../collectors/closing-card.js';
import { repeatsPlain } from '../collectors/same-question.js';
import { asksAllOf, asksInPassing, goesOnWith, isAskedIn, planAsk, talkOf, REPLY_SHOWS_MS, type Plan, type Talk } from '../collectors/reports.js';
import { fingerprintAsk, parseClosingBlock } from '../collectors/t3.js';
import { collected, draftFacts, draftNames } from '../collectors/thread-drafts.js';
import { classifyWorkspace } from '../config.js';
import type { Store } from '../db.js';
import { personTimeZone } from '../person-time.js';
import { noteAskedAgain, type Replaced } from '../services/asked-again.js';
import { extractDecisionProgress, showedAll } from '../services/decisions.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import { askPushAlias, pushKey, runKey } from '../services/push.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import { emptyEvidence, isInPassing, isPlaceholder, onOneRun, sameFailure, stopped, tellsOfFailure, time, BEHIND, LEFT_LIST, MAYBE_ASKED_SINCE,
  NOT_PENDING, OUT_OF_SIGHT, RECOVERED, REWORDED, type AskInput, type EnvironmentAskStore, type RunStart, type StoredAsk, type ThreadEvidence } from './asks.js';
import { closedByThread, linkedSource, type LinkedSource } from './linked-source.js';
import { APPROVAL_ANSWERED, approvalOf, changedWords } from './approvals.js';
import { turnsOf } from './passing-asks.js';
import { questionOf, REQUEST_ENDS } from './questions.js';
import { SIGN_IN_ANSWERS, SIGN_IN_ENDS, withoutCodes } from './sign-ins.js';
import { textHash, type Environment } from './types.js';

/** Why the open cards of a machine closed when a person took the machine out of Connections. */
export const MACHINE_REMOVED = 'machine_removed';
/**
 * How the history reader closes a card without anybody having dealt with it: the thread left T3's
 * list, a request left T3 with its thread or its row, or the agent asked something newer.
 */
const PUT_AWAY_BY_READER = ['settled_in_t3', 't3_request_archived', 't3_request_removed', ASKED_AGAIN];
/** How a card says that a person closed it by hand, and not with an answer. */
const BY_HAND = ['marked_done_in_inbox', 'batch_done_in_inbox', 'manual_done'];
/** How long a closed ask is left to a reader that may have just stopped: two of its checks, each with its bound. */
const READER_CLOSES_MS = 45_000;
/** How long the card of a question or a sign-in waits for its words, which T3 sends right after it says that one waits. */
const WORDS_WAIT_MS = 5_000;

type NewCard = Omit<InboxCard, 'id' | 'updatedAt'>;

/** A paired machine's thread as a card names it. */
export const scoped = (environmentId: string, threadId: string) => '@' + environmentId + '/' + threadId;
/** The ask a linked card shows, by the ID it has in the ask store. */
export const shownAsk = (source: Pick<LinkedSource, 'environmentId' | 'threadId' | 'askId'>) =>
  scoped(source.environmentId, source.threadId) + '/' + source.askId;

/** What a person reads when their answer comes too late, by the note the ask or its card closed with. */
export function whyClosed(note: string | null, machine: string): string {
  switch (note) {
    case 'answered_in_t3': return 'This was already answered in T3.';
    case 'answered_in_dusk': return 'This was already answered.';
    case 'allowed_in_t3': case 'allowed_for_session_in_t3': return 'This was already allowed in T3.';
    case 'allowed_in_dusk': case 'allowed_for_session_in_dusk': return 'This was already allowed.';
    case 'cancelled_in_t3': return 'This was cancelled in T3.';
    case LEFT_LIST: return 'This thread was archived, settled, deleted or moved to another machine in T3.';
    case NOT_PENDING: return 'T3 no longer waits for this.';
    case SIGN_IN_ANSWERS.save: return 'This was already saved.';
    case SIGN_IN_ANSWERS.decline: return 'This was already declined.';
    case SIGN_IN_ENDS.saved: return 'This was already saved in T3.';
    case SIGN_IN_ENDS.linked: return 'This machine was already connected in T3.';
    case SIGN_IN_ENDS.declined: return 'This was already declined in T3.';
    case SIGN_IN_ENDS.failed: return 'T3 could not connect this machine.';
    case SIGN_IN_ENDS.cancelled: return 'T3 stopped asking for this before it got an answer.';
    case REQUEST_ENDS.cancelled: return 'The agent was stopped before it got an answer.';
    case REQUEST_ENDS.expired: return 'The agent\'s session ended before it got an answer.';
    case RECOVERED: return 'The agent has gone on since this run failed.';
    case ASKED_AGAIN: return 'The agent has asked something newer since.';
    case BEHIND: return 'This thread waits for something else first. This question comes back after that.';
    case OUT_OF_SIGHT: return 'So much happened in this thread since that nothing shows whether somebody answered. Look in T3, and answer there.';
    case MAYBE_ASKED_SINCE:
      return 'So much happened in this thread since that the agent may wait for something else by now. Look in T3, or answer in your own words.';
    case REWORDED: return 'The agent changed what it asks. Read it again, then answer.';
    case MACHINE_REMOVED: return `${machine} was taken out of Machines.`;
    default: return 'The agent has moved on from this question.';
  }
}

export interface Filed {
  /** The cards of new asks, which may alert. */
  opened: InboxCard[];
  changed: boolean;
  /** How long until an ask that waits for the history reader wants another look, in milliseconds. */
  next: number | null;
  /** The cards that a newer question of their agent closed. */
  replaced: Replaced[];
}

/**
 * Files the asks of paired machines as cards of this inbox, in the same table and in the same words as
 * the asks the history reader finds. News goes one way, from an ask to its card: opened, worded anew,
 * closed. What a person did to the card stays, whatever its ask does next.
 *
 * Two readers can bring an ask of this computer. While the history reader works, its card is the one
 * copy, and the link only files what that reader leaves out. While it does not, the link keeps the
 * card. Both name the thread by T3's own ID, so an ask stays one card in both directions.
 */
export class LinkedCards {
  /** Until when an ask is an old one, which never alerts, in milliseconds. A report that says FAILED has its own, and so has a question in plain words. */
  oldUntil = { asks: -Infinity, reports: -Infinity, plain: -Infinity, agentTurns: -Infinity, discovery: -Infinity };
  /**
   * What a card says besides its ask: this computer's T3 ID and the contexts decide its thread and its
   * context, and the person's zone when it is due.
   */
  private places = '';
  /** Since when the history reader fails, in milliseconds, or null while it reads. */
  private failingSince: number | null = -Infinity;
  /** Whether it has failed for so long that the link keeps the cards it filed. */
  private tookOver = false;
  /** Whether a card came back since `file` ran. */
  private cameBack = false;

  constructor(private readonly config: RuntimeConfig, private readonly store: Store, private readonly asks: EnvironmentAskStore,
    private readonly machine: (id: string) => Pick<Environment, 'name' | 'kind' | 'addedAt'> | undefined,
    /** T3's run list of the ask's thread, which says when a run known by its ID alone started. */
    private readonly runs: (ask: StoredAsk) => Iterable<RunStart> = () => [],
    /** A person opened the card of an ask again, so the ask opens too, where its thread can take an answer. */
    private readonly reopen: (ask: StoredAsk) => void = () => {},
    /** What T3 showed of the ask's thread, or null while it lists no such thread. */
    private readonly evidence: (ask: StoredAsk) => ThreadEvidence | null = () => null,
    /** What the person's own words settle in an ask, as far as a plan has read them. */
    private readonly read: (ask: StoredAsk) => WordsRead | null = () => null) {}

  /** Brings the card of every ask that changed up to date. */
  file(): Filed {
    const result: Filed = { opened: [], changed: this.cameBack, next: null, replaced: [] };
    this.cameBack = false;
    const due = this.asks.due();
    if (!due.length) return result;
    const reader = localHistoryState(this.config);
    this.store.transaction(() => {
      for (const ask of due) {
        try {
          // One ask that cannot be filed keeps no other from its card.
          const wait = this.store.transaction(() => (ask.status === 'open' ? this.show(ask, reader, result) : this.close(ask, reader, result)));
          if (wait > 0) result.next = Math.min(result.next ?? Infinity, Math.ceil(wait));
        } catch (error) {
          console.warn('[cards] a paired machine\'s ask could not be filed:', (error as Error).message);
        }
      }
      noteAskedAgain(this.store, result.replaced);
    });
    // Only the threads of this computer are stored with a count of their open cards.
    if (result.changed && due.some((ask) => ask.environmentId === this.config.t3EnvironmentId)) this.store.reconcileWorkstreamsFromOpenCards();
    return result;
  }

  /**
   * Looks at the cards themselves. When a person opened one again, its ask opens too, and stays open until
   * they answer it. While T3 does not list its thread only the card is open, and an answer says why it cannot
   * go. A question or an approval of T3's own closes again: once T3 no longer waits for it, nothing takes an
   * answer. After a start, and once the contexts or the person's zone
   * changed, `file` words every open ask again. Once the history reader has failed for a while, `file`
   * does so for this computer: the cards that reader filed become the link's, over which a person can
   * still answer them. Returns whether a card changed.
   */
  check(): boolean {
    const failing = localHistoryState(this.config) === 'unreadable';
    this.failingSince = failing ? this.failingSince ?? Date.now() : null;
    const takesOver = this.failingSince !== null && Date.now() - this.failingSince >= READER_BOUNDS.handOverMs;
    const places = JSON.stringify([this.config.t3EnvironmentId, this.config.workspaces, personTimeZone()]);
    if (places !== this.places) this.asks.refile();
    else if (takesOver && !this.tookOver) this.asks.refile(this.config.t3EnvironmentId);
    this.places = places;
    this.tookOver = takesOver;
    let closed = false;
    for (const id of this.asks.cardsWithoutAsk(this.asks.machines().filter((machine) => this.machine(machine)))) {
      const card = this.store.getCardById(id)!;
      const source = linkedSource(card)!;
      const ask = this.asks.get(shownAsk(source));
      if (card.reopenedAt && !source.request) {
        if (ask) this.reopen(ask);
        continue;
      }
      if (this.machine(source.environmentId)) this.finish(card, ask?.resolutionNote ?? 'superseded_in_t3', ask);
      else this.finish(card, MACHINE_REMOVED);
      closed = true;
    }
    if (closed) this.store.reconcileWorkstreamsFromOpenCards();
    return closed;
  }

  /** Whether the link brings what this machine's threads say. The history reader does for this computer, until the link took over. */
  keeps(environmentId: string): boolean {
    return environmentId !== this.config.t3EnvironmentId || this.tookOver;
  }

  /** Every open and snoozed card. */
  private unfinished(): InboxCard[] {
    return [...this.store.listCards('open'), ...this.store.listCards('snoozed')];
  }

  /**
   * A person took a machine out of Connections: its open cards close and say so, and its asks are
   * forgotten. The history reader keeps the cards it filed for this computer, unless it does not read:
   * then nothing would ever close them.
   */
  remove(environmentId: string) {
    const isLocal = environmentId === this.config.t3EnvironmentId;
    const readerReads = isLocal && localHistoryState(this.config) !== 'unreadable';
    const link = `t3-thread://v2/${environmentId}/`;
    this.store.transaction(() => {
      for (const card of this.unfinished()) {
        const source = linkedSource(card);
        // `local` is no machine: it stands for this computer until T3 has written its ID.
        const filed = !readerReads && environmentId !== 'local' && card.threadLink?.startsWith(link);
        if (source ? source.environmentId === environmentId : filed) this.finish(card, MACHINE_REMOVED);
      }
      this.asks.forget(environmentId);
      this.store.answers.forgetThreads(scoped(environmentId, ''));
      this.store.asksRead.forgetThreads(scoped(environmentId, ''));
      this.store.forgetPrunedThreads(scoped(environmentId, ''));
      // The threads of this computer have no machine in their names. From now on only the reader hears how its own questions end.
      for (const { threadId, requestId } of isLocal ? this.store.answers.typed() : []) {
        const card = threadId.startsWith('@') ? null : this.store.getCardByAsk(threadId, requestId);
        const isReaders = readerReads && card !== null && !linkedSource(card);
        if (!threadId.startsWith('@') && !isReaders) this.store.answers.settle(threadId, requestId);
      }
    });
    this.store.reconcileWorkstreamsFromOpenCards();
  }

  /** Files an open ask. Returns how long it still waits for the history reader, in milliseconds. */
  private show(ask: StoredAsk, reader: LocalHistoryState, result: Filed): number {
    const machine = this.machine(ask.environmentId);
    // An ask of a machine that is not in Connections waits until the machine is back.
    if (!machine) return 0;
    // One that T3 asks anew has a card that is done, and its words come right after too.
    const since = !ask.cardId ? ask.createdAt : this.store.getCardById(ask.cardId)?.status === 'done' ? ask.updatedAt : null;
    const isUnread = ask.content.question === null || ask.content.signIn === null || ask.content.waitsForAction === true;
    const wait = isUnread && since ? time(since) + WORDS_WAIT_MS - Date.now() : 0;
    if (wait > 0) return wait;
    const threadId = this.threadOf(ask);
    let card = ask.cardId ? this.store.getCardById(ask.cardId) : null;
    // Its card was finished and is past the time Closed keeps. It never comes back.
    if (ask.cardId && !card) return this.done(ask, null);
    // This computer got its T3 ID after the ask was filed under another machine's name for it.
    if (card && card.threadId !== threadId) card = this.unite(card, this.store.getCardByAsk(threadId, ask.askId));
    if (card && this.ofAnotherFailure(card, ask)) card = this.giveBack(card, ask);
    const report = this.untiedReport(ask);
    const reported = report ? this.store.getCardByAsk(threadId, report) : null;
    // The run's report got a card of its own before anything tied the two.
    if (card && reported) card = this.unite(card, reported);
    card ??= this.store.getCardByAsk(threadId, ask.askId) ?? reported ?? this.sameTurn(ask);
    // Two reports asking the same thing share the waiting card, including its snooze.
    if (!card && ask.content.agentTurn) {
      card = this.store.listThreadCards(threadId, 'waiting').find((c) => c.metadata.agentTurn &&
        !c.reopenedAt && repeatsPlain(ask.content, c)) ?? null;
    }
    const readers = this.keptByReader(ask, reader);
    if (readers && card && !linkedSource(card)) return this.done(ask, card.id);
    if (readers && !card) {
      const left = time(ask.createdAt) + READER_BOUNDS.askWaitMs - Date.now();
      if (left > 0) return left;
    }
    // What the history reader said on the card is of the approval before this one.
    let words = this.words(ask, threadId, card && isNewUnderItsId(ask, card) ? null : card);
    if (ask.kind !== 'request' && this.config.flowThreads?.has(threadId)) {
      const from = this.evidence(ask)?.otherwiseFrom;
      if (from !== undefined) Object.assign(words.metadata, this.config.flowThreads.quietPast(threadId, time(ask.askAt), from));
    }
    const read = this.read(ask);
    if (read?.answered) Object.assign(words.metadata, { answeredDecisions: read.answered, ...(read.askReading && { askReading: read.askReading }) });
    if (read?.closed) words.metadata.closedByWords = read.closed;
    // The person had answered all of it before the agent asked, so nobody hears of it.
    const settled = doneByWords(words);
    if (settled) this.asks.answer(ask.id, { answered: true, by: read!.closed!.said });
    const weigh = () => evaluateCardWithRules(words, this.store.listRules());
    const renewed = card !== null && isNewUnderItsId(ask, card);
    let askedAgain = card !== null && isAskedAnew(ask, card);
    // It alerts like a new one, although T3 calls it like the one before. With other words T3 can date it the same too.
    if (card && askedAgain) {
      this.store.releasePush([askPushAlias(card, this.config.t3EnvironmentId)!, ...(hasOtherWords(ask, card) ? [pushKey(card)] : [])], card.id);
    }
    // The history reader read the thread since, and left this out because the person had dealt with it.
    if (isInPassing(ask) && readers && !card && this.store.lastActivityOf(threadId) >= time(ask.askAt)) return this.done(ask, null);
    // A draft waits for a yes to its own text, so it has a card like that of a question which the agent stopped for.
    if (isInPassing(ask) && asksInPassing(words)) {
      const evidence = this.evidence(ask) ?? emptyEvidence();
      // Only its thread says what of it was dealt with, so without a card it waits until T3 shows that.
      if (!card && !evidence.marks.length) return 0;
      // A card that shows another question by now is that one's.
      const own = card && shows(card, ask) ? card : null;
      // Opened again beside a newer one, it has a key of its own.
      if (own && ask.reopenedAt) words = { ...words, fingerprint: own.fingerprint };
      if (!own && this.waitsBehind(ask, words)) return this.done(ask, null);
      const cards = this.store.listThreadCards(threadId);
      const taken = this.takenOver(ask, words, cards, own);
      if (settled && !own) {
        for (const { id } of taken) this.store.updateCardStatus(id, 'done', { resolutionNote: settled.resolutionNote, resolvedAt: read!.closed!.at });
        result.changed ||= taken.length > 0;
        return this.done(ask, null);
      }
      const plan = planAsk(words, cards, this.talk(ask, threadId, evidence, cards), taken);
      this.leave(plan, result);
      if (!plan.link) return this.done(ask, null);
      words = withItems(words, plan.items);
      const { answeredBefore, askRead } = plan;
      Object.assign(words.metadata, { reportedAt: words.askCreatedAt, ...(answeredBefore ? { answeredBefore } : {}), ...(askRead ? { askRead } : {}) });
      card = plan.link.card;
      // The same message comes back as it was, so its snooze holds.
      askedAgain = plan.link.askedAgain && card?.askMessageId !== words.askMessageId;
    } else if (!card) {
      const taken = this.takenOver(ask, words);
      card = this.store.getCardByFingerprint(words.fingerprint) ?? taken[0] ?? null;
      // The clocks of two machines are never compared: what counts is when this inbox first saw the ask. An agent
      // that stops for what it asked in passing asks anew.
      askedAgain = taken.some(({ id }) => id === card!.id) ||
        (ask.kind === 'plain' && (card?.status === 'open' || card?.status === 'snoozed') && asksInPassing(card)) ||
        (card?.status === 'done' && (closedByThread(card) !== null || !(time(ask.createdAt) <= time(card.resolvedAt))));
      const anew = card?.status === 'open' && weigh().status === 'open' && this.failedAnew(ask, card);
      // Another run's failure is not tied to the reader's card: it is news once the link takes that card over.
      if (readers && card && !linkedSource(card) && !askedAgain) return this.done(ask, anew ? null : card.id);
      askedAgain ||= anew;
    }
    askedAgain &&= !settled;
    const back = card && !askedAgain && !settled ? this.comesBack(card) : null;
    if (back) card = this.store.updateCardStatus(card!.id, back.status, { snoozedUntil: back.snoozedUntil });
    // A person finished it, and it still says the same. One that shows an earlier ask, or that the reader
    // filed, takes this ask without coming back, so that it can be answered once a person opens it again.
    else if (card && !askedAgain && (card.status === 'done' || card.status === 'hidden') && card.body === words.body &&
      linkedSource(card)?.textHash === linkedSource(words)?.textHash && linkedSource(card)?.askId === ask.askId &&
      // An older version may have stopped before a question, which nobody has seen then.
      (card.status === 'hidden' || card.metadata.reportedAt !== undefined || showedAll(card.items, words.items))) return this.done(ask, card.id);

    const { priority, score, status, appliedRuleIds } = weigh();
    // An earlier version named the card by its ask.
    const byAsk = ask.id + ':' + ask.askAt;
    const alertedAs = card && !askedAgain ? [byAsk, pushKey(card)] : [byAsk];
    const filed = this.store.upsertCard({
      ...words, priority, score, status, appliedRuleIds, resolutionNote: status === 'hidden' ? 'suppressed_by_rule' : null,
      ...(status === 'open' ? settled : {}),
      id: this.store.getCardById(ask.id) ? undefined : ask.id,
      metadata: { ...(card && !askedAgain && card.askMessageId === words.askMessageId ? otherFacts(card) : {}), ...words.metadata },
    }, { card, askedAgain });
    if (filed.pruned) return this.done(ask, null);
    this.asks.filed(ask.id, filed.card.id);
    if (settled && (filed.card.status === 'open' || filed.card.status === 'snoozed')) {
      this.store.updateCardStatus(filed.card.id, 'done', { resolutionNote: settled.resolutionNote, resolvedAt: read!.closed!.at });
      this.store.updateCardMetadata(filed.card.id, { ...filed.card.metadata, closedByWords: read!.closed });
      result.changed = true;
    }
    // The agent asked again, in the same words, what a person had opened again: this card shows the new ask alone.
    const before = card && linkedSource(card);
    if (before && before.askId !== ask.askId) this.asks.resolve(shownAsk(before), 'superseded_in_t3');
    // An ask that alerted before, also under another name, or from before this inbox kept every ask, is no news.
    const until = ask.content.agentTurn ? Math.max(this.oldUntil.plain, this.oldUntil.agentTurns)
      : ask.kind === 'plain' ? this.oldUntil.plain
      : ask.kind === 'closing' && tellsOfFailure(ask) ? this.oldUntil.reports : this.oldUntil.asks;
    const isFromBefore = ask.content.quietDiscovery || time(ask.askAt) <= until;
    const old = isFromBefore || this.store.hasPushBeenSent(byAsk);
    if (isFromBefore) this.store.markPushSent(pushKey(filed.card), filed.card.id);
    else this.store.carryPush(alertedAs, pushKey(filed.card), filed.card.id);
    // Nor is what waited on another machine before the person connected that, where dozens can wait at
    // once. This holds for the ask alone: when the agent asks the same again later, the card alerts.
    const waited = ask.environmentId !== this.config.t3EnvironmentId && !renewed && time(ask.askAt) < time(machine.addedAt);
    if (waited && filed.isNew) this.store.markPushSent(askPushAlias(filed.card, this.config.t3EnvironmentId)!, filed.card.id);
    result.changed ||= filed.changed || Boolean(back);
    if (filed.isNew && filed.card.status === 'open' && !old && !waited) result.opened.push(filed.card);
    return 0;
  }

  /** An ask as its card shows it. */
  asShown(ask: AskInput): NewCard {
    return this.words(ask, this.threadOf(ask), null);
  }

  /** Whether the card of an open ask does not say yet what the person's words settled of it. It can show fewer items than the ask has. */
  isBehind(ask: StoredAsk, { answered, closed, askReading }: WordsRead): boolean {
    const card = ask.cardId ? this.store.getCardById(ask.cardId) : null;
    if (card?.status !== 'open' && card?.status !== 'snoozed') return false;
    if (closed || !answered) return closed !== null;
    const { items, revisions, moved } = extractDecisionProgress(card);
    const isNew = (index: string) => !items[index] && !revisions[index];
    const said = extractDecisionProgress({ ...card, metadata: { askReading, answeredDecisions: answered } }, this.asShown(ask).items);
    return Object.keys(said.items).some(isNew) || Object.keys(said.moved ?? {}).some((index) => isNew(index) && !moved?.[index]);
  }

  /** What had answered an ask is no answer to it, so the card it closed is open again. One that the person closed by hand stays closed. */
  bringBack(ask: StoredAsk) {
    const card = ask.cardId ? this.store.getCardById(ask.cardId) : null;
    if (card?.status !== 'done' || !card.resolutionNote || BY_HAND.includes(card.resolutionNote) || !shows(card, ask)) return;
    const { status, snoozedUntil } = this.comesBack(card) ?? { status: 'open' as const, snoozedUntil: null };
    this.store.updateCardStatus(card.id, status, { snoozedUntil });
    this.store.reconcileWorkstreamsFromOpenCards();
    this.cameBack = true;
  }

  /** Closes the card of a closed ask, unless it shows another ask by now or a person finished it. */
  private close(ask: StoredAsk, reader: LocalHistoryState, result: Filed): number {
    const card = ask.cardId ? this.store.getCardById(ask.cardId) : this.store.getCardByAsk(this.threadOf(ask), ask.askId);
    // T3 can say later than it closed the card how a question ended.
    const isUnclear = card?.status === 'done' && closedByThread(card)?.note === NOT_PENDING && ask.resolutionNote !== NOT_PENDING;
    if (!card || (card.status !== 'open' && card.status !== 'snoozed' && !isUnclear) || !shows(card, ask)) return this.done(ask, null);
    if (this.keptByReader(ask, reader) && !linkedSource(card)) {
      const left = time(ask.updatedAt) + READER_CLOSES_MS - Date.now();
      return left > 0 ? left : this.done(ask, null);
    }
    result.replaced.push({ id: card.id, before: card });
    this.finish(card, ask.resolutionNote ?? 'superseded_in_t3', ask);
    result.changed = true;
    return this.done(ask, null);
  }

  /** Does to the other cards of a thread what a question asked in passing leaves to do. One that shows nothing took no place. */
  private leave({ items, over = [], retired }: Plan, result: Filed) {
    for (const card of over) {
      result.replaced.push({ id: card.id, before: card });
      this.finish(card, items.length ? ASKED_AGAIN : 'superseded_in_t3');
    }
    if (retired) this.store.giveUpFingerprint(retired.id);
    result.changed ||= over.length > 0 || Boolean(retired);
  }

  /**
   * The open cards that a question goes on with, those that a person opened again and then the newest first: `own`, and
   * those of what the agent had asked in passing before it asked this, also when a person opened one again. One that stands
   * beside a newer one since then is left alone, unless the agent stops for all of it now. So is one that waits for the day
   * the person moved it to. What it asks in passing goes on with the same question in plain words too.
   */
  private takenOver(ask: StoredAsk, words: NewCard, cards?: readonly InboxCard[], own: InboxCard | null = null): InboxCard[] {
    if (ask.content.agentTurn) return [];
    const nextInLine = passingFingerprint(this.threadOf(ask));
    const isTaken = (card: InboxCard) => {
      const before = this.asks.get(shownAsk({ environmentId: ask.environmentId, threadId: ask.nativeThreadId,
        askId: linkedSource(card)?.askId ?? card.askMessageId ?? '' }));
      if (!before || !(time(before.askAt) < time(ask.askAt))) return false;
      const isBack = before.status === 'open' && before.reopenedAt !== null && ask.kind === 'closing' && before.kind !== 'request';
      if (isBack && !card.metadata.draftBody && asksAllOf(words.items, card.items)) return true;
      const gaveWay = before.resolutionNote === 'superseded_in_t3' || before.resolutionNote === ASKED_AGAIN;
      if (!gaveWay && !(before.status === 'open' && card.fingerprint === nextInLine)) return false;
      if (before.kind === 'plain') return isInPassing(ask) && asksAllOf(words.items, card.items);
      // A question in plain words says nothing of the other points of a report, so both have a card then.
      const goesOn = ask.kind === 'plain' ? asksAllOf(words.items, card.items) : goesOnWith(words, before.content, asksInPassing(words));
      return asksInPassing(card) && goesOn && !this.read(before)?.keepsOpen;
    };
    return (cards ?? this.store.listThreadCards(this.threadOf(ask), 'waiting'))
      .filter((card) => (card.status === 'open' || card.status === 'snoozed') && (card.id === own?.id || isTaken(card)))
      .sort((a, b) => Number(b.id === own?.id) - Number(a.id === own?.id) || Number(Boolean(b.reopenedAt)) - Number(Boolean(a.reopenedAt)) ||
        time(b.askCreatedAt) - time(a.askCreatedAt));
  }

  /** Whether a question in plain words asks the same and waits until its thread has got past something else. */
  private waitsBehind({ environmentId, nativeThreadId }: StoredAsk, { items }: NewCard): boolean {
    return this.asks.standing(environmentId, nativeThreadId).some(({ resolutionNote, content }) =>
      resolutionNote === BEHIND && items.every((item) => isAskedIn(item, plainLines(content.summary).items)));
  }

  /** What was said on the thread of an ask, and to its cards. */
  private talk({ environmentId, nativeThreadId }: StoredAsk, threadId: string, evidence: ThreadEvidence, cards: readonly InboxCard[]): Talk {
    const turns = turnsOf(evidence);
    const placeOf = (messageId: string | null) => turns.findIndex((turn) => turn.id === messageId);
    const notShown = new Set<string | null>(this.store.repliesNotShown(threadId));
    const replies = (this.store.getRecentDispatchedReplies(14, threadId).get(threadId) ?? []).flatMap(({ cardId, messageId, createdAtMs }) => {
      const at = notShown.has(messageId) && createdAtMs > Date.now() - REPLY_SHOWS_MS ? Infinity : placeOf(messageId);
      return cardId ? [{ cardId, sentAt: new Date(createdAtMs).toISOString(), at }] : [];
    });
    const typed = this.asks.typedAnswers(environmentId, nativeThreadId)
      .map(({ cardId, messageId, at }) => ({ cardId, sentAt: at, at: placeOf(messageId) }));
    return talkOf(turns, cards, [...replies, ...typed]);
  }

  private done(ask: StoredAsk, cardId: string | null): 0 {
    this.asks.filed(ask.id, cardId);
    return 0;
  }

  /** Closes a card for its thread, and keeps how it was. The machine keeps the name it has now. */
  private finish(card: InboxCard, note: string, ask?: StoredAsk | null) {
    const source = linkedSource(card);
    const machine = source && this.machine(source.environmentId);
    const question = questionOf(card);
    const told = ask?.content.question?.told;
    const before = card.status === 'done' ? closedByThread(card) : null;
    this.store.updateCardMetadata(card.id, {
      ...card.metadata,
      ...(machine ? { environment: { ...source, environmentName: machine.name, environmentKind: machine.kind } } : {}),
      ...(question && told ? { t3Question: { ...question, told } } : {}),
      closedByThread: { status: card.status, snoozedUntil: card.snoozedUntil, ...before, note, ...(ask?.closure?.by ? { by: ask.closure.by } : {}) },
    });
    // By the time its ask closed, the next report finds the answer that the person typed in T3. With a time, the card of
    // a draft would count as answered.
    const resolvedAt = before ? card.resolvedAt : card.kind === 'outbound_draft' ? null : ask?.resolvedAt;
    this.store.updateCardStatus(card.id, 'done', { resolutionNote: note, ...(resolvedAt ? { resolvedAt } : {}) });
  }

  /** How a card that nobody finished comes back once its ask is open again, or null for any other card. */
  private comesBack(card: InboxCard): Pick<InboxCard, 'status' | 'snoozedUntil'> | null {
    const before = closedByThread(card);
    if (before?.status === 'snoozed' && time(before.snoozedUntil) > Date.now()) return before;
    if (before) return { status: 'open', snoozedUntil: null };
    // A plan closes one as asked again too, once it has read that a newer card has it.
    if (card.status !== 'done' || card.metadata.closedByReading || !PUT_AWAY_BY_READER.includes(card.resolutionNote ?? '')) return null;
    // The reader notes how a request was before its row was gone. One that a person hid stays off the list.
    const was = (card.metadata.t3RuntimeRequest as { before?: { status?: string; snoozedUntil?: string | null } } | undefined)?.before;
    if (card.resolutionNote === 't3_request_removed' && was?.status === 'hidden') return null;
    if (card.resolutionNote === 't3_request_removed' && was?.status === 'snoozed' && time(was.snoozedUntil) > Date.now()) {
      return { status: 'snoozed', snoozedUntil: was.snoozedUntil! };
    }
    return { status: 'open', snoozedUntil: null };
  }

  /**
   * Whether the other asks of a thread wait behind the card of this one, which itself still stands. They do until a
   * person, or a rule of theirs, puts the card away. When the person opens it again, they stay next to it. An answer to
   * a question of T3 does not put it away: T3 says that it is over, or waits on it once more. What T3 asks once more is
   * in front again.
   */
  isInFront(id: string, newer?: Pick<AskInput, 'kind' | 'askAt' | 'content'>): boolean {
    const ask = this.asks.get(id);
    if (!ask) return true;
    const isAnew = Boolean(newer && newer.kind === 'request' && newer.content.signIn === undefined && time(newer.askAt) > time(ask.askAt));
    if (!ask.cardId) {
      const probe = newer ? { ...ask, ...newer } : ask;
      return !this.store.isPrunedAskPutAway(this.words(probe, this.threadOf(ask), null));
    }
    const card = this.store.getCardById(ask.cardId);
    if (!card) return isAnew;
    if (card.status === 'hidden') return false;
    if (isAnew) return true;
    if (ask.reopenedAt || card.reopenedAt) return false;
    return card.status !== 'done' || this.comesBack(card) !== null || isAskedAnew(ask, card);
  }

  /** Whether the history reader brings the asks of this one's machine: it is this computer's, and nothing says the reader fails. */
  private keptByReader(ask: StoredAsk, reader: LocalHistoryState): boolean {
    return ask.environmentId === this.config.t3EnvironmentId && reader !== 'unreadable';
  }

  /** The thread as its card names it: by T3's own ID on this computer, as the history reader does, and with the machine elsewhere. */
  private threadOf(ask: AskInput): string {
    return ask.environmentId === this.config.t3EnvironmentId ? ask.nativeThreadId : scoped(ask.environmentId, ask.nativeThreadId);
  }

  /**
   * The FAILED report that names no run and that a run without a report of its own may have written, until
   * another run turns out to hold it.
   */
  private untiedReport({ id, environmentId, nativeThreadId, content }: AskInput): string | null {
    const report = content.untiedReport ?? null;
    return report && this.asks.reportOfAnotherRun(environmentId, nativeThreadId, report, id, content.runId || null) ? null : report;
  }

  /**
   * Whether a run without a report of its own holds the card of a report that another run wrote. It took
   * that card while T3 gave nothing to tell the two runs apart, and now it is a new failure.
   */
  private ofAnotherFailure(card: InboxCard, ask: StoredAsk): boolean {
    return isPlaceholder(ask) && Boolean(card.askMessageId) && card.askMessageId !== this.untiedReport(ask);
  }

  /** Leaves a card to the report it was filed for. That report closed when the newer run failed, so its card closes too. */
  private giveBack(card: InboxCard, ask: StoredAsk): null {
    const source = linkedSource(card);
    if (source?.askId !== ask.askId) return null;
    const its = { ...source, askId: card.askMessageId!, runId: undefined };
    const metadata = { ...card.metadata, environment: its };
    this.store.updateCardMetadata(card.id, metadata);
    const report = this.asks.get(shownAsk(its));
    if ((card.status === 'open' || card.status === 'snoozed') && report?.status !== 'open') {
      this.finish({ ...card, metadata }, report?.resolutionNote ?? 'superseded_in_t3');
    }
    return null;
  }

  /**
   * The card of another ask from the same failed turn: the run seen without a report first, and its report
   * or question since. A question the person has not seen gets its own card once they finished the run's,
   * and its own alert: the run's alert was for the card they finished.
   */
  private sameTurn(ask: StoredAsk): InboxCard | null {
    if (ask.kind !== 'failed' && !ask.content.runFailed) return null;
    for (const other of this.asks.failuresWithCard(ask.environmentId, ask.nativeThreadId)) {
      if (other.id === ask.id || !sameFailure(other, ask, this.runs(ask))) continue;
      const card = this.store.getCardById(other.cardId!);
      if (!card || !shows(card, other)) continue;
      const finished = card.status === 'hidden' || (card.status === 'done' && !this.comesBack(card));
      if (!finished || ask.kind !== 'closing') return card;
      const run = linkedSource(card)?.runId;
      if (run) this.store.releasePush([runKey(ask.environmentId, ask.nativeThreadId, run)], card.id);
      return null;
    }
    return null;
  }

  /** Whether an ask says that another run failed than the one an open card tells of. One that fails in the same words is news too. */
  private failedAnew(ask: StoredAsk, card: InboxCard): boolean {
    if (!tellsOfFailure(ask) && !ask.content.runFailed) return false;
    const before = this.asks.get(scoped(ask.environmentId, ask.nativeThreadId) + '/' + (linkedSource(card)?.askId ?? card.askMessageId));
    return !before || !onOneRun(before, ask, this.runs(ask));
  }

  /** Two cards of one ask, `card` under an earlier name of its thread: one stays, with what the person did to either. */
  private unite(card: InboxCard, other: InboxCard | null): InboxCard {
    if (!other || other.id === card.id) return card;
    if (other.status === 'open' && card.status !== 'open') {
      this.store.updateCardStatus(other.id, card.status, { resolutionNote: card.resolutionNote, snoozedUntil: card.snoozedUntil });
    }
    this.store.updateCardStatus(card.id, 'done', { resolutionNote: 'superseded_duplicate' });
    return this.store.getCardById(other.id)!;
  }

  private words(ask: AskInput, threadId: string, card: InboxCard | null): NewCard {
    const { content } = ask;
    // The alert of a sign-in names its thread, whose title can hold the link or the code. The history reader takes them out too.
    const threadTitle = content.signIn ? withoutCodes(content.threadTitle) : content.threadTitle;
    const machine = this.machine(ask.environmentId);
    const requestAt = ask.kind === 'request'
      ? (card && time(linkedSource(card)?.askAt) > time(ask.askAt) ? linkedSource(card)!.askAt : ask.askAt)
      : undefined;
    const environment: LinkedSource = {
      environmentId: ask.environmentId, environmentName: machine?.name ?? ask.environmentId, environmentKind: machine?.kind ?? 'desktop',
      threadId: ask.nativeThreadId, askId: ask.askId, request: ask.kind === 'request',
      ...(requestAt ? { askAt: requestAt } : {}),
      // A run that T3 calls failed alerts once, whatever is known of it first. One that it says ended well does not count.
      ...(content.runId && (ask.kind === 'failed' || content.runFailed) ? { runId: content.runId } : {}),
    };
    // What a question or an approval says is known from the history reader. The link knows only that T3 waits on it.
    if (ask.kind === 'request' && card?.metadata.t3RuntimeRequest) {
      const updatesApproval = Boolean(content.approval && card.metadata.t3Approval);
      const summary = updatesApproval ? content.summary : card.summary;
      const body = updatesApproval ? content.body : card.body;
      const title = updatesApproval ? `${threadTitle}: ${summary}` : card.title;
      return { ...card, threadTitle, title, summary, body, workspace: classifyWorkspace(this.config, content.threadTitle),
        priority: card.basePriority, status: 'open',
        metadata: { environment, closingState: 'NEEDS YOU', ...(content.question ? { t3Question: content.question } : {}),
          ...(content.approval ? { t3Approval: content.approval } : {}),
          ...(content.signIn || card.metadata.t3SignIn ? { t3SignIn: content.signIn ?? card.metadata.t3SignIn } : {}) } };
    }
    const report = this.untiedReport(ask);
    const messageId = ask.kind === 'request' ? null : isPlaceholder(ask) ? report : ask.askId;
    // Without a report of its own a failed run says why it failed. Words stored for it can be another run's.
    const { summary, body: all } = isPlaceholder(ask) && !report ? stopped(content.failure) : content;
    const { text, drafts } = collected(all);
    if (text !== all) environment.textHash = textHash(all);
    const writtenAt = content.writtenAt ?? ask.askAt;
    const block = messageId && ask.kind !== 'plain' ? parseClosingBlock(text, writtenAt) : null;
    const said = block && (block.state === 'NEEDS YOU' || block.state === 'FAILED' || isInPassing(ask))
      ? readClosingAsk(threadId, text, block, drafts)
      : ask.kind === 'plain' ? readPlainQuestion(threadId, text, { ask: summary, offer: Boolean(content.offer) }, drafts)
        : unread(ask, summary);
    // Identical wording must not take over an ordinary card.
    if (content.agentTurn) said.fingerprint = fingerprintAsk(threadId, 'agent-turn', textHash(ask.askId));
    return {
      ...closingCard(said, {
        threadId, threadTitle, threadLink: 't3-thread://v2/' + ask.environmentId + '/' + ask.nativeThreadId,
        workspace: classifyWorkspace(this.config, content.threadTitle), text, messageId, createdAt: writtenAt,
        buriedTurns: content.buriedTurns ?? 0,
      }),
      metadata: { environment, closingState: said.state, ...(content.agentTurn ? { agentTurn: true } : {}), ...(content.reminded ? { reminded: true } : {}),
        ...(content.runFailed ? { runFailed: true } : {}),
        ...(content.failure ? { failure: content.failure } : {}),
        ...draftFacts(messageId, said.drafts, draftNames(threadId, (id) => this.store.threadDrafts(id))),
        // Without a value it also takes the words from before off the card, once T3 asks something that no card can show.
        ...(ask.kind === 'request' ? { t3Question: content.question ?? undefined, t3Approval: content.approval, t3SignIn: content.signIn ?? undefined } : {}) },
    };
  }
}

/** Whether a card shows this ask now. A question asked again, or a failed run's report, takes over the card of the ask before it. */
function shows(card: InboxCard, ask: StoredAsk): boolean {
  const source = linkedSource(card);
  if (source) return source.askId === ask.askId;
  const request = card.metadata.t3RuntimeRequest as { requestId?: unknown; turnItemId?: unknown } | undefined;
  const names = [card.askMessageId, request?.requestId, request?.turnItemId];
  return names.includes(ask.askId) || Boolean(ask.content.untiedReport && names.includes(ask.content.untiedReport));
}

/** Whether a question or an approval of T3 was answered on its card, here or in T3. A question that may stay open can go out without any answer to tell. */
const wasAnswered = (card: InboxCard) => Boolean(questionOf(card)?.told?.length) || card.resolutionNote === 'answered_in_dusk'
  || (approvalOf(card) !== null && APPROVAL_ANSWERED.test(card.resolutionNote ?? ''));

/** The newest T3 request time this card has stood for, separate from `askCreatedAt` which keeps alert deduplication steady while open. */
const latestRequestAt = (card: InboxCard) => Math.max(time(card.askCreatedAt), time(linkedSource(card)?.askAt));

/**
 * Whether T3 asked for something new under the ID of what a closed card shows, since that card closed. The clock here
 * alone does not say so: a machine that was taken out of Connections and is back brings an ask that a person had put away.
 * Such an ask has no card noted yet. A sign-in never comes again under its ID, whatever time T3's list gives it. An approval
 * with other words than the card's asks for something new too, whatever its time.
 */
const isNewUnderItsId = (ask: StoredAsk, card: InboxCard) => ask.kind === 'request' && ask.content.signIn === undefined &&
  card.status === 'done' && (hasOtherWords(ask, card) || ((ask.cardId === null || ask.cardId === card.id) && card.resolvedAt !== null &&
    time(ask.createdAt) >= time(card.resolvedAt) && time(ask.askAt) > latestRequestAt(card)));

/** Whether an approval has other words by now than those a card of its machine was filed with. */
const hasOtherWords = (ask: StoredAsk, card: InboxCard) => linkedSource(card) !== null && changedWords(approvalOf(card), ask.content.approval);

/** Whether T3 waits once more on a question or an approval of this card: after an answer, or since the card was closed. */
const isAskedAnew = (ask: StoredAsk, card: InboxCard) =>
  (ask.kind === 'request' && card.status === 'done' && wasAnswered(card)) || isNewUnderItsId(ask, card);

/** An ask without closing lines: a question or an approval T3 waits on, or a run that failed without a report. */
function unread(ask: AskInput, summary: string): ClosingAsk {
  const failed = ask.kind === 'failed';
  // An agent that goes on by itself once a limit is over waits for nobody.
  const priority = !failed ? ask.content.priority : ask.content.failure?.goesOn ? 'normal' : 'urgent';
  return {
    state: failed ? 'FAILED' : 'NEEDS YOU', kind: failed ? 'failed_run' : ask.content.cardKind, priority,
    summary, askText: summary, fingerprint: ask.id, items: [], drafts: [],
  };
}

/** What a card notes of its ask that the link does not know itself, such as what the history reader read. */
function otherFacts(card: InboxCard): Record<string, unknown> {
  const { environment, closingState, agentTurn, reminded, draftId, draftIds, draftBody, draftContact, draftChannel, runId, runFailed, failure, answeredDecisions,
    changedItemIndices, remainingCount, closedByThread: before, closedByWords, reportedAt, answeredBefore, ...facts } = card.metadata;
  return facts;
}
