import type { RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { fieldTouchClass } from '@/lib/type-scale';
import { cn } from '@/lib/utils';

export interface HideCardFormProps {
  keyword: string;
  onKeyword: (value: string) => void;
  reason: string;
  onReason: (value: string) => void;
  /** Which of the two buttons waits for the server. */
  waiting: 'once' | 'remember' | null;
  busy: boolean;
  onHide: (remember: boolean) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Fields and buttons at the size of a thumb, for the sheet on a phone. */
  roomy?: boolean;
}

/** Hides the card, once or with a rule for similar ones. A panel on a computer, a sheet on a phone. */
export function HideCardForm({ keyword, onKeyword, reason, onReason, waiting, busy, onHide, inputRef, roomy = false }: HideCardFormProps) {
  const field = cn(
    'w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)]',
    roomy ? 'h-11 px-3 text-[16px]' : cn('h-8 px-2.5 text-[12.5px]', fieldTouchClass)
  );
  const size = roomy ? 'default' : 'compact';
  const button = roomy ? 'h-11 flex-1 px-2' : undefined;
  return (
    <>
      <p className={cn('text-[var(--ink-secondary)]', roomy ? 'text-[14px] leading-[20px]' : 'mt-1 text-[12.5px] leading-[18px]')}>
        Save a rule so similar items skip this queue next time.
      </p>
      <div className={cn('mt-3', roomy ? 'space-y-2.5' : 'space-y-2')}>
        <input
          ref={inputRef}
          type="text"
          value={keyword}
          onChange={(event) => onKeyword(event.target.value)}
          aria-label="Keyword or sender to match"
          placeholder="Keyword or sender to match"
          className={field}
        />
        <input
          type="text"
          value={reason}
          onChange={(event) => onReason(event.target.value)}
          aria-label="Reason"
          placeholder="Example: routine staging notice handled by CI"
          className={field}
        />
      </div>
      <div className={cn('flex items-center gap-2', roomy ? 'mt-4' : 'mt-3 justify-end')}>
        <Button type="button" size={size} className={button} variant={roomy ? 'secondary' : 'ghost'} loading={waiting === 'once'} disabled={busy} onClick={() => onHide(false)}>
          Hide once
        </Button>
        <Button type="button" size={size} className={button} variant="primary" loading={waiting === 'remember'} disabled={busy} onClick={() => onHide(true)}>
          Remember and hide
        </Button>
      </div>
    </>
  );
}
