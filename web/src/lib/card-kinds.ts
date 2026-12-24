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
import { isHostAlert } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import type { InboxCard } from '@/lib/types';
import type { Tone } from '@/components/ToneBadge';
import { getRemainingDecisionItems, type UrgencyLevel } from '@/lib/urgency';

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
  card: Pick<InboxCard, 'kind' | 'source' | 'title' | 'summary' | 'metadata'> &
    Partial<Pick<InboxCard, 'askMessageId' | 'items'>>
): string {
  if (isHostAlert(card) || card.kind === 'tracker_triage' || card.kind === 'linked_item') return card.title;
  const total = card.items?.length ?? 0;
  if (total > 1) {
    const remaining = getRemainingDecisionItems({
      askMessageId: card.askMessageId ?? null,
      items: card.items ?? [],
      metadata: card.metadata,
    });
    if (remaining.length > 0 && remaining.length < total) {
      return remaining[0].ask;
    }
  }
  return card.summary;
}

/** Who the card is from, as the queue and the detail header show it. An agent can name its thread with marks. */
export function cardSource(card: Pick<InboxCard, 'kind' | 'sender' | 'threadTitle'>): string {
  return plainWords(card.sender ?? card.threadTitle ?? KIND_META[card.kind].label);
}

export const URGENCY_TONE: Record<UrgencyLevel, Tone> = {
  urgent: 'urgent',
  high: 'high',
  normal: 'normal',
  low: 'low',
};
