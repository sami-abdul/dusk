import { MessageCircleWarning } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cardToastRef } from '@/lib/cardToast';
import { openChat } from '@/lib/maintenance-chat';
import type { InboxCard, MaintenanceAbout } from '@/lib/types';
import { WRONG_HERE } from './maintenance-words';

/** A card as the chat calls it: under the name that notices give it. */
export const aboutCard = (card: InboxCard): MaintenanceAbout => ({ kind: 'card', id: card.id, name: cardToastRef(card).cardTitle ?? card.title });

/** "Something is wrong here" at the head of a card on a computer. It opens the chat with the card in its box. */
export function WrongHere({ card }: { card: InboxCard }) {
  return (
    <Tooltip content={WRONG_HERE}>
      <Button type="button" size="icon-compact" variant="ghost" aria-label={WRONG_HERE} data-wrong-here className="shrink-0" onClick={() => openChat(aboutCard(card))}>
        <MessageCircleWarning />
      </Button>
    </Tooltip>
  );
}
