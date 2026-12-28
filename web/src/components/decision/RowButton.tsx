import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** A button on a question: 28px beside a mouse, and 44px where a finger works it. `roomy` is a phone. */
export function RowButton({ roomy, className, ...props }: ComponentProps<typeof Button> & { roomy: boolean }) {
  return (
    <Button
      type="button"
      size={roomy ? 'default' : 'compact'}
      className={cn(roomy ? 'h-11 px-3.5' : 'pointer-coarse:h-11 pointer-coarse:px-3.5', className)}
      {...props}
    />
  );
}

/** Behind the name of the answer that the agent says it would take. */
export const Recommended = () => <>{' '}<span data-recommended className="ml-1.5 font-normal opacity-70">Recommended</span></>;
