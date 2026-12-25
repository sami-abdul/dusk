import { useLayoutEffect, useRef } from 'react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { Button } from '@/components/ui/button';
import { cardHeadline } from '@/lib/card-kinds';
import { askedOn } from '@/lib/card-request';
import type { InboxCard } from '@/lib/types';

/** When what a card asks came. One that an agent works on asks nothing by itself, however old or new it is. */
const askedAt = ({ request, askCreatedAt }: InboxCard): string => (request ? request.ask?.askCreatedAt ?? '' : askCreatedAt);

/** The card that waits in the same thread with the newest question, if that came after the one of this card. */
export function newerInThread(cards: readonly InboxCard[], card: InboxCard): InboxCard | null {
  if (!card.threadId) return null;
  const later = cards.filter((one) =>
    one.threadId === card.threadId && one.status === 'open' && one.id !== card.id && askedAt(one) > askedAt(card));
  return later.sort((a, b) => askedAt(b).localeCompare(askedAt(a)))[0] ?? null;
}

/** The conversation, which scrolls under the strip. */
const viewBelow = (strip: HTMLElement) => strip.parentElement?.querySelector<HTMLElement>('[role="region"]') ?? null;

/** Stands over the conversation of a card whose agent has asked something newer since, and leads there. */
export function NewerInThread({ card, onOpen }: { card: InboxCard; onOpen: () => void }) {
  const strip = useRef<HTMLDivElement>(null);
  /** The question the conversation has made room for, and how much. */
  const room = useRef({ id: '', height: 0 });
  // It can come while a person reads. What they read stays where it is on the screen, also when a still newer
  // question takes its place. Measured every time: on a turned phone its words may stand on another number of lines.
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const height = el.offsetHeight;
    const view = viewBelow(el);
    if (view && room.current.id !== card.id) view.scrollTop += height - room.current.height;
    room.current = { id: card.id, height };
  });
  // And so it does when the strip goes.
  useLayoutEffect(() => {
    const el = strip.current;
    const view = el && viewBelow(el);
    if (!el || !view) return;
    return () => {
      view.scrollTop -= el.offsetHeight;
      room.current = { id: '', height: 0 };
    };
  }, []);
  return (
    <div
      ref={strip}
      role="status"
      data-newer-in-thread={card.id}
      className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--brand-soft)] px-4 py-2 text-xs text-[var(--ink)]"
    >
      <p className="line-clamp-2 min-w-0">
        Newer in this thread: “<InlineMarkdown plainLinks text={cardHeadline(askedOn(card))} />”
      </p>
      <Button type="button" size="compact" variant="secondary" onClick={onOpen}>
        Open it
      </Button>
    </div>
  );
}
