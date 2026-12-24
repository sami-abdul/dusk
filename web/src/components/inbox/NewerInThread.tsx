import { useLayoutEffect, useRef } from 'react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { Button } from '@/components/ui/button';
import { cardHeadline } from '@/lib/card-kinds';
import type { InboxCard } from '@/lib/types';

/** The newest card that waits in the same thread and came after this one. */
export function newerInThread(cards: readonly InboxCard[], card: InboxCard): InboxCard | null {
  if (!card.threadId) return null;
  const later = cards.filter(({ id, threadId, status, askCreatedAt }) =>
    threadId === card.threadId && status === 'open' && id !== card.id && askCreatedAt > card.askCreatedAt);
  return later.sort((a, b) => b.askCreatedAt.localeCompare(a.askCreatedAt))[0] ?? null;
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
        Newer in this thread: “<InlineMarkdown plainLinks text={cardHeadline(card)} />”
      </p>
      <Button type="button" size="compact" variant="secondary" onClick={onOpen}>
        Open it
      </Button>
    </div>
  );
}
