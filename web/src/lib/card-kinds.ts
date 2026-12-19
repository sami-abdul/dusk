import {
  AlertTriangle,
  GitPullRequest,
  KeyRound,
  Layers,
  Mail,
  ShieldAlert,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import type { InboxCard } from '@/lib/types';
import type { Tone } from '@/components/ToneBadge';
import type { UrgencyLevel } from '@/lib/urgency';

export const KIND_META: Record<InboxCard['kind'], { label: string; icon: LucideIcon }> = {
  decision: { label: 'Decision', icon: Sparkles },
  outbound_draft: { label: 'Client draft', icon: Mail },
  auth_grant: { label: 'Sign-in or grant', icon: KeyRound },
  pr_review: { label: 'PR review', icon: GitPullRequest },
  connector_alert: { label: 'Connector alert', icon: ShieldAlert },
  tracker_triage: { label: 'Tracker triage', icon: Layers },
  failed_run: { label: 'Failed run', icon: AlertTriangle },
};

/** The line a card is known by: the ask's summary, or the title for cards the system wrote. */
export function cardHeadline(card: Pick<InboxCard, 'kind' | 'title' | 'summary'>): string {
  return card.kind === 'connector_alert' || card.kind === 'tracker_triage' ? card.title : card.summary;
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
