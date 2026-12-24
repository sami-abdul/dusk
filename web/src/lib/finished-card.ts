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
/** The conversation that such a card stands for. */
export const threadOfFinished = (cardId: string) => cardId.slice(FINISHED_CARDS.length);

/** The name of what is finished in a sentence, which has a full stop of its own. */
export const quoted = (what: string) => `“${what.trim().replace(/\.+$/, '')}”`;

const machineIn = (link: string) => /^t3-thread:\/\/v2\/([^/]+)\//.exec(link)?.[1];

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
