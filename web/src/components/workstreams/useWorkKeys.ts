import { useEffect, useRef } from 'react';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { ensureShortcutGuardInstalled, isShortcutSuppressedAfterInvoluntaryBlur, modalDialogOpen } from '@/lib/shortcut-guard';

/** Where the arrow keys scroll or move something of their own. */
const OWN_ARROWS = '[role="tablist"], [role="slider"], [data-work-side]';

export interface WorkKeys {
  /** Goes to the workstream above or below. */
  step: (by: 1 | -1) => void;
  search: () => void;
  /** Closes what lies on top. False when nothing does. */
  escape: () => boolean;
}

/** J and K or the arrows walk through the list, / goes to the search, Escape closes what is open. */
export function useWorkKeys(keys: WorkKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    ensureShortcutGuardInstalled();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainKey(event) || event.shiftKey) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target) || modalDialogOpen()) return;
      const { step, search, escape } = latest.current;
      if (event.key === 'Escape') {
        if (escape()) event.preventDefault();
        return;
      }
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      const key = event.key.toLowerCase();
      if (key === '/') {
        event.preventDefault();
        search();
        return;
      }
      const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
      if (arrow && event.target instanceof Element && event.target.closest(OWN_ARROWS)) return;
      const by = key === 'j' || event.key === 'ArrowDown' ? 1 : key === 'k' || event.key === 'ArrowUp' ? -1 : 0;
      if (by === 0) return;
      event.preventDefault();
      step(by);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
