import { AlertCircle, AlertTriangle, Loader2 } from 'lucide-react';
import type { CardOutboxBadge } from '@/components/composer/useOutbox';
import { ToneBadge } from '@/components/ToneBadge';

/** What a list says of a card whose answer is not in T3 yet. */
export function OutboxMark({ badge }: { badge: CardOutboxBadge }) {
  if (badge.status === 'sending') {
    return (
      <ToneBadge tone="brand" data-queue-outbox="sending" icon={<Loader2 className="size-2.5 motion-safe:animate-spin" strokeWidth={2.2} aria-hidden />}>
        Sending
      </ToneBadge>
    );
  }
  if (badge.status === 'queued') return <ToneBadge tone="neutral" data-queue-outbox="queued" numeric>{badge.count} queued</ToneBadge>;
  return badge.status === 'unconfirmed' ? (
    <ToneBadge tone="high" data-queue-outbox="unconfirmed" icon={<AlertTriangle className="size-2.5" strokeWidth={2.2} aria-hidden />}>
      Unconfirmed
    </ToneBadge>
  ) : (
    <ToneBadge tone="urgent" data-queue-outbox="failed" icon={<AlertCircle className="size-2.5" strokeWidth={2.2} aria-hidden />}>
      Send failed
    </ToneBadge>
  );
}
