import { isFlowCard } from '@dusk/shared/flow';
import { machineIn } from './open-in-t3';
import type { FinishedWork, InboxCard } from './types';

/**
 * What the person tells an agent about something that it finished goes out as a reply to a card does: it waits while T3
 * is away, and arrives once. All of that is made for cards, so this one stands for what is finished. No list shows it.
 */

/** How the IDs of these cards begin. */
export const FINISHED_CARDS = 'finished:';
/** It is named after the conversation, so that what was typed is still there when the agent finishes something newer in it. */
export const finishedCardId = ({ threadId }: Pick<FinishedWork, 'threadId'>) => FINISHED_CARDS + threadId;
export const isFinishedCard = (cardId: string) => cardId.startsWith(FINISHED_CARDS);
/** How the ID begins under which the words for a question of Flow are kept. That one stands in no list either. */
export const FLOW_CARDS = 'flow:';
/** The ID under which what is typed on a card is kept. A question of Flow has the same one there and on its card in Needs you. */
export const typedUnder = (card: InboxCard) => (isFlowCard(card) ? `${FLOW_CARDS}ask:${card.metadata.flowAsk}?` : card.id);
/** Whether a card of this ID stands for something else and opens nowhere as a card. */
export const isStandIn = (cardId: string) => isFinishedCard(cardId) || cardId.startsWith(FLOW_CARDS);

/** The name of what is finished in a sentence, which has a full stop of its own. */
export const quoted = (what: string) => `“${what.trim().replace(/\.+$/, '')}”`;

/** `here` is T3's ID of this computer. Only an agent on it can open a file that goes along. */
export function finishedCard({ id, threadId, thread, link, machine, what, at }: FinishedWork, groupId: string, here: string | undefined): InboxCard {
  const own = ['local', here].includes(machineIn(link));
  return {
    id: finishedCardId({ threadId }), fingerprint: id, askMessageId: id, kind: 'decision', status: 'open',
    // The body stays empty, because other words for the same piece do not make it another one
    title: what, summary: what, body: '', items: [],
    workspace: groupId, groupId, threadId, threadTitle: thread, threadLink: link,
    metadata: own ? {} : { environment: { environmentName: machine, thisDevice: false } },
    priority: 'normal', basePriority: 'normal', score: 0, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
    sourceRef: null, sender: null, channel: null, buriedTurns: 0, askCreatedAt: at, snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    appliedRuleIds: [], updatedAt: at,
  };
}
