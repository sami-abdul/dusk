import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cardToastRef } from '@/lib/cardToast';
import { openChat } from '@/lib/maintenance-chat';
import type { InboxCard, MaintenanceAbout } from '@/lib/types';
import { TELL_AGENT } from './maintenance-words';

/** A card as the chat calls it: under the name that notices give it. */
export function aboutCard(card: InboxCard): MaintenanceAbout {
  const { cardTitle, exact } = cardToastRef(card);
  return { kind: 'card', id: card.id, name: cardTitle ?? card.title, ...(exact && { exact }) };
}

/** "Tell the maintenance agent" at the head of a card on a computer. It opens the chat with the card in its box. */
export function TellAgent({ card }: { card: InboxCard }) {
  return (
    <Tooltip content={TELL_AGENT}>
      <Button type="button" size="icon-compact" variant="ghost" aria-label={TELL_AGENT} data-tell-agent className="shrink-0" onClick={() => openChat(aboutCard(card))}>
        <MessageCircle />
      </Button>
    </Tooltip>
  );
}
