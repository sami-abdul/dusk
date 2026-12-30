import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** A button on a question: 28px beside a mouse, and 44px where a finger works it. `roomy` is a phone. `wraps` lets a long name go on in a second line. */
export function RowButton({ roomy, wraps, className, ...props }: ComponentProps<typeof Button> & { roomy: boolean; wraps?: boolean }) {
  return (
    <Button
      type="button"
      size={roomy ? 'default' : 'compact'}
      className={cn(
        roomy ? 'h-11 px-3.5' : 'pointer-coarse:h-11 pointer-coarse:px-3.5',
        wraps && 'h-auto max-w-full whitespace-normal text-left [overflow-wrap:anywhere]',
        wraps && (roomy ? 'min-h-11 py-3' : 'min-h-7 py-2 pointer-coarse:h-auto pointer-coarse:min-h-11'),
        className,
      )}
      {...props}
    />
  );
}

/** Behind the name of the answer that the agent says it would take. The wide space stays above where the word goes on in a second line. */
export const Recommended = () => <>{' \u2002'}<span data-recommended className="whitespace-nowrap font-normal opacity-70">Recommended</span></>;
