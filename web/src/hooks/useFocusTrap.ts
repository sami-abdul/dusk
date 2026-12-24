import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    return el.offsetParent !== null || el === document.activeElement;
  });
}

let nextTrapId = 1;
const activeTrapStack: number[] = [];

/**
 * Traps Tab / Shift+Tab focus inside an open modal or portaled dialog and restores focus to the
 * previously active element when closed. Nested traps (such as a portaled picker inside a modal)
 * yield to the topmost open trap automatically.
 */
export function useFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  opts: { autoFocus?: boolean } = {}
): void {
  const { autoFocus = true } = opts;
  const opened = useRef(0);

  useIsoLayoutEffect(() => {
    if (!open || typeof document === 'undefined' || typeof window === 'undefined') return;
    const opening = (opened.current += 1);
    const trapId = nextTrapId++;
    activeTrapStack.push(trapId);
    const activeAtOpen =
      typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const previouslyFocused =
      activeAtOpen &&
      activeAtOpen !== document.body &&
      activeAtOpen !== document.documentElement &&
      !activeAtOpen.closest('[data-pending-dialog]')
        ? activeAtOpen
        : null;

    const focusContainer = () => {
      if (activeTrapStack[activeTrapStack.length - 1] !== trapId) return;
      const container = containerRef.current;
      if (!container) return;
      if (container.contains(document.activeElement)) return;
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    };

    const handleTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      if (activeTrapStack[activeTrapStack.length - 1] !== trapId) return;
      const container = containerRef.current;
      if (!container) return;
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      // A menu that was opened from the dialog hangs outside it, and has its own keys
      if (active && !container.contains(active) && active.closest('[role="menu"]')) return;
      if (event.shiftKey) {
        if (!active || !container.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || !container.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    let timer: number | null = null;
    if (autoFocus) {
      focusContainer();
      if (!containerRef.current || !containerRef.current.contains(document.activeElement)) {
        timer = window.setTimeout(focusContainer, 25);
      }
    }

    window.addEventListener('keydown', handleTab, true);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('keydown', handleTab, true);
      const idx = activeTrapStack.lastIndexOf(trapId);
      if (idx !== -1) activeTrapStack.splice(idx, 1);
      const handBack = () => {
        const container = containerRef.current;
        const current = document.activeElement;
        const focusNeedsRestore =
          !current ||
          current === document.body ||
          current === document.documentElement ||
          (container !== null && container.contains(current));
        if (
          focusNeedsRestore &&
          previouslyFocused &&
          document.contains(previouslyFocused) &&
          !previouslyFocused.closest('[inert]')
        ) {
          previouslyFocused.focus();
        }
      };
      handBack();
      // While a dialog leaves with a motion it is still in the page, and React ends its commit by
      // putting the focus back into it. So it is handed back once more after that.
      queueMicrotask(() => {
        if (opened.current === opening) handBack();
      });
    };
  }, [open, containerRef, autoFocus]);
}
