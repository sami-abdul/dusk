import { isPendingDraft, isWaitingOnOperator } from '@dusk/shared';
import type { CommsItem, CommsWaitReason } from './types';

// Who counts as waiting is a shared rule: the server count and the badge have to agree.
export { countWaitingOnOperator, isPendingDraft, isWaitingOnOperator } from '@dusk/shared';

export const WAIT_REASON_LABELS: Record<CommsWaitReason, string> = {
  operator_replied: 'You replied last',
  automated: 'Automated message',
  acknowledged: 'Closed with thanks',
  call: 'Call record',
  unparsed: 'Summary note',
  archive_backfill: 'Historical archive',
  bridge_stub: 'System notice',
  handled_by_team: 'Handled by team',
  resolved_by_reconciler: 'Reconciled',
};

export type CommsAttention =
  | { kind: 'waiting_on_you'; label: 'Waiting on you' }
  | { kind: 'draft'; label: 'Draft, not sent' }
  | { kind: 'quiet'; label: string };

/** How a conversation reads in the list: who has the next move, and why. */
export function describeCommsAttention(
  item: Pick<CommsItem, 'direction' | 'state' | 'waitReason'>
): CommsAttention {
  if (isWaitingOnOperator(item)) return { kind: 'waiting_on_you', label: 'Waiting on you' };
  if (isPendingDraft(item)) return { kind: 'draft', label: 'Draft, not sent' };
  if (item.state === 'approved') return { kind: 'quiet', label: 'Sent' };
  if (item.state === 'archived') return { kind: 'quiet', label: 'Archived' };
  if (item.waitReason) return { kind: 'quiet', label: WAIT_REASON_LABELS[item.waitReason] };
  if (item.direction === 'waiting_external') {
    return { kind: 'quiet', label: WAIT_REASON_LABELS.operator_replied };
  }
  return { kind: 'quiet', label: 'No reply needed' };
}

/**
 * The subject as a reader wants it: without the date stamp the collector appends, and dropped
 * when it only repeats the contact's name.
 */
export function commsSubjectLine(item: Pick<CommsItem, 'subject' | 'contact'>): string | null {
  const subject = item.subject.replace(/\s+·\s+\d{4}-\d{2}-\d{2}$/, '').trim();
  if (!subject || subject.toLowerCase() === item.contact.trim().toLowerCase()) return null;
  return subject;
}

/** The preview without the mail address that follows a sender's name. */
export function commsPreviewLine(item: Pick<CommsItem, 'preview'>): string {
  return item.preview.replace(/\s*<[^<>\s]+@[^<>\s]+>/g, '').trim();
}

export type CommsChannelGroup = 'WhatsApp' | 'Missive' | 'Email' | 'Slack' | 'Calls' | 'Other';

export function normalizeChannelGroup(channel: string): CommsChannelGroup {
  const low = channel.toLowerCase();
  if (low === 'slack') return 'Slack';
  if (low.includes('whatsapp')) return 'WhatsApp';
  if (low.includes('missive')) return 'Missive';
  if (low.includes('outlook') || low.includes('mail') || low.includes('zoho') || low.includes('gmail')) return 'Email';
  if (low.includes('call') || low.includes('fathom')) return 'Calls';
  return 'Other';
}
