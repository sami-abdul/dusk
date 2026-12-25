import { X } from 'lucide-react';
import { CopyAction } from '@/components/rich/CopyAction';
import { Button } from '@/components/ui/button';
import { cardSource } from '@/lib/card-kinds';
import type { InboxCard } from '@/lib/types';

/**
 * In place of the box, on a card with somebody's message. An answer there goes to that person and not to an agent, so
 * nobody has to guess who reads what they type. Words from when this card had a box are still here.
 */
export function AnswerInComms({ card, typed, onForget, onOpenComms }: {
  card: InboxCard; typed: string; onForget: () => void; onOpenComms?: (commsId: string) => void;
}) {
  const who = cardSource(card);
  const { commsId } = card.metadata;
  return (
    <div data-answer-in-comms className="flex shrink-0 flex-col gap-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>Your answer goes to {who}{card.channel && card.channel !== who ? ` in ${card.channel}` : ''}.</span>
        {onOpenComms && typeof commsId === 'string' && (
          <Button type="button" size="compact" variant="secondary" className="pointer-coarse:h-11" onClick={() => onOpenComms(commsId)}>
            Reply in Comms
          </Button>
        )}
      </div>
      {typed.trim() && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2">
          <span className="max-h-24 min-w-0 flex-[1_1_12rem] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">You typed here before: {typed}</span>
          <CopyAction label="Copy" getText={() => typed} />
          <Button type="button" size="compact" variant="ghost" leadingIcon={X} onClick={onForget}>Remove</Button>
        </div>
      )}
    </div>
  );
}
