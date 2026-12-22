import {
  AlertTriangle,
  GitPullRequest,
  KeyRound,
  Layers,
  Link2,
  Mail,
  ShieldAlert,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import type { InboxCard } from '@/lib/types';
import type { Tone } from '@/components/ToneBadge';
import { getRemainingDecisionItems, type UrgencyLevel } from '@/lib/urgency';

/** A health card whose answer is a pick in Settings, such as the card that asks for a tidying plan. */
export function opensTidyingPlan(card: Pick<InboxCard, 'metadata'>): boolean {
  // A pick card raised before `settingsTarget` existed carries only its check id.
  return card.metadata?.settingsTarget === 'tidying-plan' || card.metadata?.checkId === 'pick-tidying-plan';
}

/** What an unlinked card says about follow-ups: a pick in Settings, or a sign-in done directly. */
export function unlinkedCardNote(card: Pick<InboxCard, 'metadata'>): string {
  return opensTidyingPlan(card)
    ? 'Follow-ups cannot be dispatched to an agent from here. Pick a plan in Settings, and this card closes on its own.'
    : 'Follow-ups cannot be dispatched to an agent from here. Complete the sign-in directly, then confirm completion or click Done.';
}

export const KIND_META: Record<InboxCard['kind'], { label: string; icon: LucideIcon }> = {
  decision: { label: 'Decision', icon: Sparkles },
  outbound_draft: { label: 'Client draft', icon: Mail },
  auth_grant: { label: 'Sign-in or grant', icon: KeyRound },
  pr_review: { label: 'PR review', icon: GitPullRequest },
  connector_alert: { label: 'Connector alert', icon: ShieldAlert },
  tracker_triage: { label: 'Tracker triage', icon: Layers },
  failed_run: { label: 'Failed run', icon: AlertTriangle },
  linked_item: { label: 'Linked account', icon: Link2 },
};

/** The line a card is known by: the ask's summary (preferring remaining open items after partial answers), or the title for system cards. */
export function cardHeadline(
  card: Pick<InboxCard, 'kind' | 'title' | 'summary'> &
    Partial<Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>>
): string {
  if (card.kind === 'connector_alert' || card.kind === 'tracker_triage' || card.kind === 'linked_item') return card.title;
  const total = card.items?.length ?? 0;
  if (total > 1) {
    const remaining = getRemainingDecisionItems({
      askMessageId: card.askMessageId ?? null,
      items: card.items ?? [],
      metadata: card.metadata ?? {},
    });
    if (remaining.length > 0 && remaining.length < total) {
      return remaining[0].ask;
    }
  }
  return card.summary;
}

/** Who the card is from, as the queue and the detail header show it. */
export function cardSource(card: Pick<InboxCard, 'kind' | 'sender' | 'threadTitle'>): string {
  return card.sender ?? card.threadTitle ?? KIND_META[card.kind].label;
}

export const URGENCY_TONE: Record<UrgencyLevel, Tone> = {
  urgent: 'urgent',
  high: 'high',
  normal: 'normal',
  low: 'low',
};
