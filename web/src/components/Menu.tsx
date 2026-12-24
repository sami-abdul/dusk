import { forwardRef, useState, type ComponentProps, type ComponentPropsWithoutRef } from 'react';
import { DropdownContent, DropdownMenu } from '@/components/ui/dropdown';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFinger } from '@/hooks/useMediaQuery';
import { safeArea } from '@/lib/safe-area';

/** The stock menu. Where a finger works the page, the back gesture closes it. */
export function Menu({ open, onOpenChange, ...props }: ComponentProps<typeof DropdownMenu>) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const change = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  useBackLayer(BACK.menu, useFinger() && shown, () => change(false));
  return <DropdownMenu {...props} open={shown} onOpenChange={change} />;
}

/** The list of a stock menu. It keeps clear of the notch, the home bar and the line at the top. */
export const MenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof DropdownContent>>(
  function MenuContent(props, ref) {
    return <DropdownContent collisionBoundary={safeArea()} {...props} ref={ref} />;
  }
);
