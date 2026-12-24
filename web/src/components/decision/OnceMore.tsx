import { cn } from '@/lib/utils';
import type { Once } from './logic';
import { RowButton } from './RowButton';

/** Why an answer asks for a second press. */
const WHY: Record<Once, string> = {
  outside: 'This reaches people outside.',
  final: 'This cannot be taken back.',
  unsure: 'This may reach people outside, or cannot be taken back.',
};

export interface OnceMoreProps {
  once: Once;
  /** The words of the message that the question was read from. Without a reading the question itself holds them. */
  quote?: string;
  says: string;
  /** What else goes out with it, as in "your note, 2 files". */
  rides: string;
  roomy: boolean;
  /** The second press, where the question is the only one. Elsewhere that is Send. */
  second?: { sending: boolean; canSend: boolean; onSend: () => void; onBack: () => void };
}

/** What a chosen answer does, before it goes out: the agent's own words, and the exact answer to them. */
export function OnceMore({ once, quote, says, rides, roomy, second }: OnceMoreProps) {
  const pair = (name: string, words: string) => (
    <p className={cn('flex [overflow-wrap:anywhere]', roomy ? 'mt-1 flex-col' : 'gap-2 @max-md:mt-1 @max-md:flex-col @max-md:gap-0')}>
      <span className="w-26 shrink-0 text-[var(--ink-tertiary)]">{name}</span>
      <span className="min-w-0 whitespace-pre-wrap">{words}</span>
    </p>
  );
  return (
    <div role="alert" data-once={once} className={cn('mt-2 rounded-[10px] bg-[var(--u-high-soft)] px-3 py-2 text-[var(--ink)]', roomy ? 'text-[13.5px] leading-[20px]' : 'text-[12.5px] leading-[19px]')}>
      <p className="font-[580] text-[var(--u-high-ink)]">{WHY[once]}</p>
      {quote && pair('The agent wrote', `“${quote}”`)}
      {pair('You answer', `“${says}”`)}
      {rides && pair('With it', rides)}
      {second && (
        <div className={cn('mt-2.5 flex flex-wrap items-center', roomy ? 'gap-2' : 'gap-1.5')}>
          <RowButton roomy={roomy} variant="primary" data-send-decisions loading={second.sending} disabled={!second.canSend} onClick={second.onSend}>
            Send this answer
          </RowButton>
          <RowButton roomy={roomy} variant="ghost" data-once-back disabled={second.sending} onClick={second.onBack}>
            Back
          </RowButton>
        </div>
      )}
    </div>
  );
}
