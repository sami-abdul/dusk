import { forwardRef, useEffect, useState, type ComponentProps, type ComponentPropsWithoutRef } from 'react';
import { DropdownContent, DropdownMenu } from '@/components/ui/dropdown';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFinger } from '@/hooks/useMediaQuery';
import { safeArea } from '@/lib/safe-area';

/** A finger's click comes this long after it has left the screen, at the latest. */
const CLICK_COMES_MS = 400;

/** The click of the finger that is on the screen now reaches nobody. */
function dropTap(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drop = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') over();
  };
  const listeners: [string, (event: Event) => void][] = [
    // The browser sends these three once the finger is gone
    ['mousedown', drop], ['mouseup', drop], ['click', drop],
    ['pointerup', () => { timer = setTimeout(over, CLICK_COMES_MS); }],
    // It scrolls, or this is the next press already
    ['pointercancel', () => over()], ['pointerdown', () => over()],
  ];
  function over() {
    clearTimeout(timer);
    for (const [type, heard] of listeners) window.removeEventListener(type, heard, true);
  }
  for (const [type, heard] of listeners) window.addEventListener(type, heard, true);
}

/**
 * The stock menu closes as soon as a finger touches the page beside it, and its layer over the page is gone with it. The
 * click comes later and would press what lies there, such as the button that opens the menu again.
 */
export function useTapOnlyCloses(open: boolean): void {
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const down = ({ pointerType, target }: PointerEvent) => {
      // A browser gives the click of a mouse to nobody then
      if (pointerType !== 'mouse' && (target as Partial<Element> | null)?.closest?.('[data-slot="popup-shield"]')) dropTap();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open]);
}

/** The stock menu. Where a finger works the page, the back gesture closes it, and a tap beside it does that and nothing else. */
export function Menu({ open, onOpenChange, ...props }: ComponentProps<typeof DropdownMenu>) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const change = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  useBackLayer(BACK.menu, useFinger() && shown, () => change(false));
  useTapOnlyCloses(shown);
  return <DropdownMenu {...props} open={shown} onOpenChange={change} />;
}

/** The list of a stock menu. It keeps clear of the notch, the home bar and the line at the top. */
export const MenuContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof DropdownContent>>(
  function MenuContent(props, ref) {
    return <DropdownContent collisionBoundary={safeArea()} {...props} ref={ref} />;
  }
);
