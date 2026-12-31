import { isHostAlert } from '@dusk/shared';
import { takesRequest } from '@dusk/shared/card-requests';
import { plainWords } from '@dusk/shared/markdown';
import { isFlowCard } from '@dusk/shared/flow';
import { approvalOf } from '@dusk/shared/t3-approvals';
import type { InboxCard } from '@/lib/types';
import type { Tone } from '@/components/ToneBadge';
import { getRemainingDecisionItems, type CardRow, type UrgencyLevel } from '@/lib/urgency';

export const KIND_WORDS: Record<InboxCard['kind'], string> = {
  decision: 'Question',
  outbound_draft: 'Draft to send',
  auth_grant: 'Sign-in or access',
  pr_review: 'Pull request',
  connector_alert: 'Alert',
  tracker_triage: 'Due items',
  failed_run: 'Failed run',
  linked_item: 'Linked account',
};
const PULL_REQUEST = /\bpull requests?\b|\bmerge requests?\b|\bprs?\b|\/pull\/\d/i;
/** Code hosts are places one is on. Every other service is one a person is in. */
const ON_IT = new Set(['GitHub', 'GitLab']);

export interface CardFace {
  /** What the card is, in plain words. */
  kind: string;
  /**
   * Whether an agent waits behind the card. Only an agent reads an answer, and only an agent can use a tool, so without
   * one the card has no questions to decide and no tip to connect something.
   */
  agent: boolean;
  /** Whether the card has a box: its agent reads what is typed there, or one starts with it. */
  box: boolean;
  /** Where the link of the card leads while that is not a thread in T3: "on GitHub", "in Linear". */
  place: string | null;
}

/** What a card is and has, for every part of the page that shows one. */
export function cardFace(
  card: Pick<InboxCard, 'kind' | 'source' | 'threadId' | 'channel' | 'summary' | 'items' | 'metadata'>
): CardFace {
  const service = card.kind === 'linked_item' ? card.channel : null;
  const request = card.metadata.t3RuntimeRequest as { type?: string } | undefined;
  const asked = [card.summary, ...card.items.map(({ ask }) => ask)].join('\n');
  return {
    kind: isHostAlert(card) ? KIND_WORDS.connector_alert
      : approvalOf(card) || request?.type === 'approval_request' ? 'Approval'
        // Its kind also covers merges and deploys that name no pull request.
        : card.kind === 'pr_review' && !PULL_REQUEST.test(asked) ? KIND_WORDS.decision
          : service ?? KIND_WORDS[card.kind],
    agent: card.threadId !== null,
    box: card.threadId !== null || takesRequest(card),
    place: service && card.threadId === null ? `${ON_IT.has(service) ? 'on' : 'in'} ${service}` : null,
  };
}

/** The line a card is known by: the ask's summary (preferring remaining open items after partial answers), or the title for system cards. */
export function cardHeadline(
  card: Pick<InboxCard, 'kind' | 'source' | 'title' | 'summary' | 'metadata'> &
    Partial<Pick<InboxCard, 'askMessageId' | 'items' | 'askReading'>> & Pick<CardRow, 'part'>
): string {
  if (isFlowCard(card)) return card.metadata.flowTitle ?? card.summary;
  if (isHostAlert(card) || card.kind === 'tracker_triage' || card.kind === 'linked_item') return card.title;
  const total = card.items?.length ?? 0;
  if (total > 1) {
    const remaining = getRemainingDecisionItems({
      askMessageId: card.askMessageId ?? null,
      items: card.items ?? [],
      metadata: card.metadata,
      part: card.part,
    });
    // A row with several questions of a card that has more is known by the card, and one with a single question by that.
    if (remaining.length > 0 && remaining.length < total && (!card.part || remaining.length === 1)) {
      return remaining[0].ask;
    }
    // Without a title of its own a card is known by one of its questions, and that one can stand in another row.
    if (card.part && !card.askReading && remaining.length > 0 && card.items?.some(({ ask }) => ask === card.summary)) {
      return remaining[0].ask;
    }
  }
  if (card.askReading) return card.askReading.title;
  return card.summary;
}

/** Who the card is from, as the queue and the detail header show it. An agent can name its thread with marks. */
export function cardSource(card: Parameters<typeof cardFace>[0] & Pick<InboxCard, 'sender' | 'threadTitle'>): string {
  if (isFlowCard(card) && card.metadata.flowPlace) return plainWords(card.metadata.flowPlace);
  return plainWords(card.sender ?? card.threadTitle ?? cardFace(card).kind);
}

export const URGENCY_TONE: Record<UrgencyLevel, Tone> = {
  urgent: 'urgent',
  high: 'high',
  normal: 'normal',
  low: 'low',
};
