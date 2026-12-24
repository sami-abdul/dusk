import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { DropdownContent } from '@/components/ui/dropdown';
import { safeArea } from '@/lib/safe-area';

/** The list of a stock menu. It keeps clear of the notch, the home bar and the line at the top. */
export const MenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof DropdownContent>>(
  function MenuContent(props, ref) {
    return <DropdownContent collisionBoundary={safeArea()} {...props} ref={ref} />;
  }
);
