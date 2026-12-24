import { useCallback, useState } from 'react';
import { Check } from 'lucide-react';
import type { CommsPerson } from '@/lib/comms-people';
import { shortName } from '@/lib/comms-words';
import { cn } from '@/lib/utils';
import { useFingers } from './controls';

const KEY = 'ci.comms.thenNext';

/** Whether the next person opens after a send. One choice for the whole screen, remembered in this browser. */
export function useThenNext(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return window.localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  });
  const choose = useCallback((next: boolean) => {
    setOn(next);
    try {
      if (next) window.localStorage.setItem(KEY, '1');
      else window.localStorage.removeItem(KEY);
    } catch {
      // Kept for this page
    }
  }, []);
  return [on, choose];
}

/** "Then open Mira": turns a send into send and next. Hidden when nobody comes next. */
export function ThenNext({ next, on, onChange }: { next: CommsPerson | null; on: boolean; onChange: (on: boolean) => void }) {
  const fingers = useFingers();
  if (!next) return null;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      data-then-next={next.id}
      onClick={() => onChange(!on)}
      className={cn(
        '-mx-1 inline-flex max-w-[200px] items-center gap-1.5 rounded-md px-1 text-[12px] leading-[17px] text-[var(--ink-secondary)] outline-none hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
        fingers ? '-my-1 h-11' : 'h-[22px]'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'inline-flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
          on ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--on-brand)]' : 'border-[var(--field-border)]'
        )}
      >
        {on && <Check className="size-2.5" strokeWidth={3.2} />}
      </span>
      <span className="truncate">Then open {shortName(next)}</span>
    </button>
  );
}
