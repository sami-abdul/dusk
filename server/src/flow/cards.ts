import { isDeepStrictEqual } from 'node:util';
import { askedFirst, answerStands, isFlowCard, isWholeAsk, placeList, placeOf, titleOf, wholeOf } from '@dusk/shared/flow';
import { FLOW_ANSWER_STANDS_MS, type FlowAnswer, type FlowList, type InboxCard } from '@dusk/shared/types';
import type { Store } from '../db.js';
import { pushKey } from '../services/push.js';
import type { SyncEngine } from '../sync.js';

const SEEN = 'flow_cards';
export const answerInFlow = { error: 'Answer this question in Flow.' };

/** Older pages can put these cards off and bring them back, but never settle them or reopen an answer. */
export function canMove(card: InboxCard | null, to: string, until?: string | null): boolean {
  return !card || !isFlowCard(card) || ((card.status === 'open' || card.status === 'snoozed') &&
    (to === 'open' || (to === 'snoozed' && !!until)));
}

export function closeMissingQuestion(store: Store, card: InboxCard, list: FlowList | undefined) {
  store.updateCardMetadata(card.id, { ...card.metadata, flowGone: true });
  store.updateCardStatus(card.id, 'done', {
    snoozedUntil: card.snoozedUntil,
    resolutionNote: list ? 'This question is no longer in Flow.' : 'The Flow list is unavailable.',
  });
}

/** The list owns the questions. Only their place in the inbox, including a snooze, belongs to the cards. */
function align(store: Store, list: FlowList | undefined, answers: readonly FlowAnswer[], now: number) {
  const placed = list && placeList(list);
  const byAsk = new Map(answers.map(a => [a.ask, a]));
  const first = store.getMeta(SEEN) === null;
  const at = new Date(now).toISOString();
  const notices: InboxCard[] = [];
  let next = Infinity;

  store.transaction(() => {
    if (first && list) store.setMeta(SEEN, at);
    const waiting = store.db.prepare("SELECT id FROM cards WHERE fingerprint GLOB 'flow:*' AND status IN ('open','snoozed')").all();
    const toCheck = new Set(waiting.map(row => String(row.id)));
    // A press already put the card in Closed. Its delivery can still fail after the question leaves.
    for (const [ask, answer] of byAsk) {
      if (!ask || answer.state !== 'back' || placed?.asks.has(ask)) continue;
      const card = store.getCardByFingerprint('flow:' + ask);
      if (card && !card.metadata.flowGone) toCheck.add(card.id);
    }
    for (const id of toCheck) {
      const card = store.getCardById(id)!;
      if (!isFlowCard(card) || placed?.asks.has(card.metadata.flowAsk)) continue;
      const { flowSentAt, flowSentNote } = card.metadata;
      if (typeof flowSentAt === 'string' && typeof flowSentNote === 'string' && byAsk.get(card.metadata.flowAsk)?.state !== 'back') {
        store.updateCardStatus(id, 'done', { resolvedAt: flowSentAt, resolutionNote: flowSentNote, snoozedUntil: card.snoozedUntil });
        continue;
      }
      closeMissingQuestion(store, card, list);
    }
    if (!placed) return;
    for (const [flowOrder, entry] of askedFirst(placed.asks.values()).entries()) {
      const ask = entry.ask!;
      const fingerprint = 'flow:' + ask.id;
      const old = store.getCardByFingerprint(fingerprint);
      const answer = byAsk.get(ask.id);
      const closed = answer && answerStands(answer, now);
      if (closed) next = Math.min(next, Date.parse(answer.at) + FLOW_ANSWER_STANDS_MS);
      const back = answer?.state === 'back' && answer.id !== old?.metadata.flowBack;
      const notify = !first && (back || (!old && !closed));
      const note = answer ? [answer.answer, answer.words].filter(Boolean).join('\n') : null;
      // If the question outlives yesterday's reply, keep its place in history for when it leaves.
      const expired = answer?.state === 'sent' && !closed;
      const snoozedUntil = !back && old?.snoozedUntil && Date.parse(old.snoozedUntil) > now ? old.snoozedUntil : null;
      const subject = isWholeAsk(entry) ? wholeOf(entry, placed) : entry.title;
      const { card } = store.upsertCard({
        fingerprint, kind: 'decision', workspace: 'flow', groupId: null, priority: 'normal', basePriority: 'normal', score: 60,
        title: subject, sender: subject,
        summary: ask.question, body: ask.question, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
        items: [], threadId: null, threadTitle: null, threadLink: null, sourceRef: null, channel: null, buriedTurns: 0,
        status: closed ? 'done' : snoozedUntil ? 'snoozed' : 'open', snoozedUntil,
        // Even a return in the same millisecond needs its own alert key.
        askCreatedAt: notify && old ? new Date(Math.max(now, Date.parse(old.askCreatedAt) + 1)).toISOString() : old?.askCreatedAt ?? at,
        resolvedAt: closed ? answer.at : null,
        resolutionNote: closed ? note : null,
        appliedRuleIds: [],
        metadata: {
          flowAsk: ask.id, flowOrder,
          flowPlace: isWholeAsk(entry) ? subject : placeOf(entry, placed), flowTitle: titleOf(entry), flowSince: ask.since,
          flowSentAt: expired ? answer.at : !answer ? old?.metadata.flowSentAt : undefined,
          flowSentNote: expired ? note : !answer ? old?.metadata.flowSentNote : undefined,
          flowNotice: notify ? 'flow:' + at : !closed ? old?.metadata.flowNotice : undefined,
          flowBack: back ? answer.id : old?.metadata.flowBack,
        },
      });
      // An older server also checks this key when catching up on alerts after a rollback.
      if (!card.metadata.flowNotice) store.markPushSent(pushKey(card), card.id);
      else if (notify || old?.metadata.flowGone) notices.push(card);
    }
  });
  return { next, notices };
}

/** Read only on a new list or answer, and once more when the next answer expires. */
export function watchFlowCards(sync: SyncEngine, store: Store, configured: boolean) {
  if (!configured) {
    if (store.getMeta(SEEN)) align(store, undefined, [], Date.now());
    return;
  }
  let previous: { list?: FlowList; answers: FlowAnswer[]; next: number } | undefined;
  let timer: NodeJS.Timeout | undefined;
  const stop = sync.subscribe(() => {
    if (!sync.flow?.hasRead) return;
    const list = sync.flow.list;
    const answers = sync.flowAnswers?.() ?? [];
    const now = Date.now();
    if (previous && list === previous.list && now < previous.next && isDeepStrictEqual(answers, previous.answers)) return;
    const { next, notices } = align(store, list, answers, now);
    previous = { list, answers, next };
    clearTimeout(timer);
    if (Number.isFinite(next)) timer = setTimeout(() => {
      previous = undefined;
      sync.announce();
    }, Math.min(next - now, FLOW_ANSWER_STANDS_MS)).unref();
    if (notices.length) sync.notifyTogether(notices);
  });
  return () => { stop(); clearTimeout(timer); };
}
